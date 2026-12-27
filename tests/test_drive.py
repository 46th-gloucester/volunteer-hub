import unittest
from datetime import date
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from fastapi import HTTPException
from upload_helpers import ROOT, IndexTestCase

from src.hub.config import LOCAL
from src.hub.photos import drive
from src.hub.photos import upload_index as idx


class DriveRequestTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.object(drive.google, "access_token", return_value="test"))
        self.remote = self.enterContext(patch.object(drive.http, "request"))

    async def test_drive_requires_a_json_object(self):
        self.remote.return_value = drive.http.HttpResponse(200, b'{"id":"file"}')
        self.assertEqual(await drive.request_json(None, "files/file"), {"id": "file"})
        for body in (b"", b"invalid", b"[]"):
            with self.subTest(body=body):
                self.remote.return_value = drive.http.HttpResponse(200, body)
                with self.assertRaises(HTTPException) as error:
                    await drive.request_json(None, "files/file")
                self.assertEqual(error.exception.status_code, 502)

    async def test_resumable_upload_requires_a_drive_location_instead_of_json(self):
        url = "https://www.googleapis.com/upload/drive/v3/files?upload_id=example"
        self.remote.return_value = drive.http.HttpResponse(200, b"", url)
        self.assertEqual(
            await drive.start_resumable_upload(None, {"id": "file"}, 10, LOCAL),
            url,
        )
        headers = self.remote.await_args_list[-1].kwargs["headers"]
        self.assertEqual(headers["X-Upload-Content-Type"], "image/jpeg")
        self.assertEqual(headers["X-Upload-Content-Length"], "10")
        for location in (
            None,
            "https://[",
            "https://example.org/upload/drive/v3/files",
            "http://www.googleapis.com/upload/drive/v3/files",
            "https://www.googleapis.com/drive/v3/files",
        ):
            with self.subTest(location=location):
                self.remote.return_value = drive.http.HttpResponse(200, b"", location)
                with self.assertRaises(HTTPException) as error:
                    await drive.start_resumable_upload(None, {}, 10, LOCAL)
                self.assertEqual(error.exception.status_code, 502)


class FolderSearchTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.props = {"album": "manual:walk", "sections": '["Cubs"]', "date": "2024-07-01"}
        self.album = {
            "id": "album",
            "parents": ["year"],
            "name": "2024-07-01 Walk (Cubs)",
            "appProperties": self.props,
        }

    async def find_albums(self, *pages):
        year = {"files": [{"id": "year"}]}
        with patch.object(drive, "request_json", side_effect=[year, *pages]):
            return await drive.event_folders(None, ROOT, 2024)

    async def test_folder_search_follows_empty_pages(self):
        pages = [{"files": [], "nextPageToken": "next"}, {"files": [{"id": "one"}]}]
        with patch.object(drive, "request_json", side_effect=pages):
            self.assertEqual(await drive.find_folder(None, "test"), "one")

    async def test_two_matching_folders_are_rejected(self):
        one, two = {"id": "one"}, {"id": "two"}
        for pages in (
            [{"files": [one, two]}],
            [{"files": [one], "nextPageToken": "next"}, {"files": [two]}],
        ):
            with self.subTest(pages=pages), patch.object(drive, "request_json", side_effect=pages):
                with self.assertRaises(HTTPException) as error:
                    await drive.find_folder(None, "test")
                self.assertEqual(error.exception.status_code, 409)

    async def test_folder_search_stops_on_repeated_or_endless_pages(self):
        for tokens in (["a", "b", "a"], [str(i) for i in range(drive.MAX_ALBUM_PAGES)]):
            pages = [{"files": [], "nextPageToken": token} for token in tokens]
            with (
                self.subTest(tokens=tokens),
                patch.object(drive, "request_json", side_effect=pages) as remote,
            ):
                with self.assertRaises(HTTPException) as error:
                    await drive.find_folder(None, "test")
                self.assertEqual(error.exception.status_code, 503)
                self.assertEqual(remote.await_count, len(tokens))

    async def test_incomplete_search_is_not_an_empty_result(self):
        with patch.object(drive, "request_json", return_value={"files": [], "incompleteSearch": True}):
            with self.assertRaises(HTTPException) as error:
                await drive.find_folder(None, "test")
            self.assertEqual(error.exception.status_code, 503)

    async def test_album_search_scopes_each_page_to_the_archive_and_year(self):
        def respond(request, path):
            params = parse_qs(urlsplit(path).query)
            query = params["q"][0]
            token = params.get("pageToken")
            if f"'{ROOT}' in parents" in query:
                self.assertIn("name='2024'", query)
                return {"files": [{"id": "year"}]}
            self.assertIn("'year' in parents", query)
            for field in ("id", "name", "parents", "appProperties"):
                self.assertIn(field, params["fields"][0])
            self.assertIn("key='hubRoot'", query)
            self.assertIn(f"value='{ROOT}'", query)
            if not token:
                return {"files": [], "nextPageToken": "more-albums"}
            self.assertEqual(token, ["more-albums"])
            return {"files": [self.album]}

        with patch.object(drive, "request_json", side_effect=respond):
            found = await drive.event_folders(None, ROOT, 2024)
        self.assertEqual(
            found, {"manual:walk": drive.EventFolder("album", ["Cubs"], date(2024, 7, 1), "Walk")}
        )

    async def test_album_search_ignores_moved_unrecognised_and_wrong_year_folders(self):
        folders = [
            {**self.album, "parents": ["outside"]},
            {**self.album, "appProperties": {**self.props, "album": "unknown:walk"}},
            {**self.album, "appProperties": {**self.props, "date": "2023-07-01"}},
            {**self.album, "appProperties": {**self.props, "sections": "Cubs"}},
            {**self.album, "appProperties": {**self.props, "date": "2024-02-30"}},
        ]
        self.assertEqual(await self.find_albums({"files": folders}), {})

    async def test_invalid_end_dates_leave_the_album_available(self):
        for end in ("2024-02-30", "2024-06-30"):
            with self.subTest(end=end):
                self.props["endDate"] = end
                found = await self.find_albums({"files": [self.album]})
                self.assertEqual(
                    found["manual:walk"], drive.EventFolder("album", ["Cubs"], date(2024, 7, 1), "Walk")
                )

    async def test_renamed_album_keeps_its_date_and_historical_sections(self):
        self.album["name"] = "Walk (evening)"
        self.props["sections"] = '["Ventures","Rovers and Rangers"]'
        found = await self.find_albums({"files": [self.album]})
        self.assertEqual(
            found["manual:walk"],
            drive.EventFolder(
                "album", ["Ventures", "Rovers and Rangers"], date(2024, 7, 1), "Walk (evening)"
            ),
        )

    async def test_album_key_must_identify_one_folder_across_pages(self):
        first = {"files": [self.album], "nextPageToken": "next"}
        found = await self.find_albums(first, {"files": [self.album]})
        self.assertEqual(found["manual:walk"].id, "album")

        other = {**self.album, "id": "second"}
        malformed = {**other, "appProperties": {**self.props, "sections": "Cubs"}}
        bad_date = {**other, "appProperties": {**self.props, "date": "2024-02-30"}}
        for before, after in [
            (self.album, other),
            (self.album, malformed),
            (malformed, self.album),
            (self.album, bad_date),
        ]:
            with self.subTest(before=before, after=after):
                with self.assertRaises(HTTPException) as error:
                    await self.find_albums({"files": [before], "nextPageToken": "next"}, {"files": [after]})
                self.assertEqual(error.exception.status_code, 409)


class AlbumFolderTests(IndexTestCase):
    camp = drive.Album(2026, ["Cubs"], None, "Camp")

    async def test_folder_with_an_ancestor_outside_the_archive_is_rejected(self):
        parents = [{"parents": ["year"]}, {"parents": ["other-drive"]}, {"parents": []}]
        with (
            patch.object(drive, "request_json", side_effect=parents),
            self.assertRaises(HTTPException) as error,
        ):
            await drive.verify_folder(self.request, "album")
        self.assertEqual(error.exception.status_code, 409)

    async def test_renamed_event_reuses_album_without_creating_or_renaming_files(self):
        with (
            patch.object(drive, "find_folder", return_value="existing") as find,
            patch.object(drive, "verify_folder") as check,
            patch.object(drive, "request_json") as remote,
        ):
            result = await drive.get_or_create_album(
                self.request, drive.Album(2026, ["Cubs"], date(2026, 7, 1), "New title"), "live:stable-id"
            )
            self.assertEqual(result, "existing")
            self.assertIn("live:stable-id", find.call_args.args[1])
            check.assert_awaited_once_with(self.request, "existing")
            remote.assert_not_awaited()

    async def test_stale_reservation_is_repaired_without_overwriting_a_concurrent_change(self):
        slot = "album:live:camp"
        await idx.reserve_folder(self.request, ROOT, slot, "stale")
        with (
            patch.object(drive, "find_folder", return_value="current"),
            patch.object(drive, "request_json", side_effect=[{"trashed": True}, {"parents": [ROOT]}]),
        ):
            folder = await drive.get_or_create_album(self.request, self.camp, "live:camp")
        self.assertEqual(folder, "current")
        self.assertEqual(await idx.find_folder(self.request, ROOT, slot), "current")
        winner = await idx.reserve_folder(self.request, ROOT, slot, "other", previous="stale")
        self.assertEqual(winner, "current")

    async def test_only_a_creation_conflict_reuses_the_reserved_folder(self):
        self.enterContext(patch.object(drive.google, "access_token", return_value="test"))
        self.enterContext(patch.object(drive, "find_folder", side_effect=[None, "year", None, "year"]))
        new_id = self.enterContext(patch.object(drive, "new_id", return_value="folder"))
        remote = self.enterContext(patch.object(drive.http, "request"))
        remote.return_value = drive.http.HttpResponse(404, b"")
        with self.assertRaises(HTTPException) as error:
            await drive.get_or_create_album(self.request, self.camp, "live:camp")
        self.assertEqual(error.exception.status_code, 502)
        remote.side_effect = [
            drive.http.HttpResponse(404, b""),
            drive.http.HttpResponse(409, b""),
            drive.http.HttpResponse(200, b'{"parents":["test-folder"]}'),
        ]
        folder = await drive.get_or_create_album(self.request, self.camp, "live:camp")
        self.assertEqual(folder, "folder")
        new_id.assert_awaited_once()

    async def test_renamed_or_moved_year_is_rejected_after_creation_conflict(self):
        for name, parent in [("2025", ROOT), ("2026", "other-root")]:
            with (
                self.subTest(name=name, parent=parent),
                patch.object(drive, "request_json", side_effect=HTTPException(409, "Conflict")),
                patch.object(drive, "verify_folder", return_value={"name": name, "parents": [parent]}),
            ):
                with self.assertRaises(HTTPException) as error:
                    await drive.create_folder(self.request, "year", ROOT, "2026")
                self.assertEqual(error.exception.status_code, 409)

    async def test_oversized_section_metadata_is_rejected_before_creating_folders(self):
        album = drive.Album(2026, ["\u00e9" * 57], None, "Camp")
        with (
            patch.object(drive, "find_folder", return_value=None),
            patch.object(drive, "new_id") as new_id,
            self.assertRaises(HTTPException) as error,
        ):
            await drive.get_or_create_album(self.request, album, "live:camp")
        self.assertEqual(error.exception.status_code, 422)
        new_id.assert_not_awaited()

    async def test_album_round_trips_through_drive(self):
        def find_folder(request, query):
            return "year" if "name='2026'" in query else None

        dated = drive.Album(2026, ["Cubs", "Scouts"], date(2026, 7, 1), "Camp")
        winter = drive.Album(2026, ["Cubs", "Scouts"], date(2026, 12, 30), "Camp", date(2027, 1, 2))
        for key, camp, name in [
            ("live:camp", dated, "2026-07-01 Camp (Cubs and Scouts)"),
            ("manual:day", dated._replace(end_date=dated.day), "2026-07-01 Camp (Cubs and Scouts)"),
            ("manual:winter", winter, "2026-12-30 Camp (Cubs and Scouts)"),
            ("manual:camp", self.camp, "Camp (Cubs)"),
        ]:
            with (
                self.subTest(key=key),
                patch.object(drive, "find_folder", side_effect=find_folder),
                patch.object(drive, "new_id", return_value="album"),
                patch.object(drive, "verify_folder"),
                patch.object(drive, "request_json") as remote,
            ):
                await drive.get_or_create_album(self.request, camp, key)
                (creation,) = remote.await_args_list
                folder = creation.args[3]
                self.assertEqual(folder["parents"], ["year"])
                self.assertEqual(folder["name"], name)
                remote.return_value = {"files": [folder]}
                found = await drive.event_folders(self.request, ROOT, 2026)
                self.assertEqual(
                    found[key], drive.EventFolder("album", camp.sections, camp.day, "Camp", camp.end_date)
                )

    async def test_album_uses_reserved_year_after_creation_conflict(self):
        await idx.reserve_folder(self.request, ROOT, f"path:{ROOT}/2026", "year")
        year = {"name": "2026", "parents": [ROOT]}
        with (
            patch.object(drive, "find_folder", side_effect=[None, None]),
            patch.object(drive, "new_id", return_value="album"),
            patch.object(drive, "verify_folder", side_effect=[year, {}]),
            patch.object(
                drive, "request_json", side_effect=[HTTPException(409, "Conflict"), {"id": "album"}]
            ) as remote,
        ):
            folder = await drive.get_or_create_album(self.request, self.camp, "live:camp")
        self.assertEqual(folder, "album")
        album = remote.await_args_list[-1].args[3]
        self.assertEqual(album["parents"], ["year"])
        self.assertEqual(album["name"], "Camp (Cubs)")
        self.assertEqual(
            album.get("appProperties"), {"hubRoot": ROOT, "album": "live:camp", "sections": '["Cubs"]'}
        )

    async def test_cached_album_is_checked_again_before_reuse(self):
        await idx.reserve_folder(self.request, ROOT, "album:live:camp", "folder")
        parents = [{"parents": ["year"]}, {"parents": [ROOT]}]
        with patch.object(drive, "request_json", side_effect=parents):
            self.assertEqual(await drive.get_or_create_album(self.request, self.camp, "live:camp"), "folder")

        with (
            patch.object(drive, "request_json", return_value={"parents": [ROOT], "trashed": True}),
            patch.object(drive, "find_folder", return_value="folder"),
            self.assertRaises(HTTPException) as error,
        ):
            await drive.get_or_create_album(self.request, self.camp, "live:camp")
        self.assertEqual(error.exception.status_code, 409)
