import { api } from "./api.js";

const $ = (id) => document.getElementById(id);

const REFRESH_AFTER = 60 * 60 * 1000;

export function createPicker(config, onChange) {
  let selected = null;
  let rejectedView;
  const initialUrl = location.href;
  const chooserUrl = new URL(initialUrl);
  for (const key of ["event", "existing", "year", "album"]) chooserUrl.searchParams.delete(key);
  let linkedChoice;
  let lastChoice;
  const sub = config.user.sub;
  const eventMonth = $("event-month");
  const search = $("search");
  const eventYear = $("event-year");
  const status = $("events-status");
  const list = $("events");
  const retry = $("retry-events");
  const newAlbumPanel = $("new-album-panel");
  const albumName = $("album-name");
  const albumDates = $("album-dates");
  const albumDate = $("album-date");
  const albumEnd = $("album-end");
  const toggleEnd = $("toggle-end");
  const albumYear = $("album-year");
  const yearOnly = $("year-only");
  const sectionsField = $("album-sections");
  const panel = $("album-matches");
  const matchStatus = $("match-status");
  const matchingEvents = $("matching-events");
  const share = $("share-upload");
  const change = $("change-destination");
  const linkStatus = $("link-status");
  const confirmEvent = $("confirm-event");
  const sectionList = new Intl.ListFormat("en-GB");
  const london = { timeZone: "Europe/London" };
  const dayMonth = { ...london, day: "numeric", month: "long" };
  const dateFormat = new Intl.DateTimeFormat("en-GB", dayMonth);
  const fullDate = new Intl.DateTimeFormat("en-GB", { ...dayMonth, year: "numeric" });
  const londonDate = new Intl.DateTimeFormat("sv-SE", london);
  const now = new Date();
  const today = londonDate.format(now);
  const startFormat = new Intl.DateTimeFormat("en-GB", { ...london, dateStyle: "long", timeStyle: "short" });

  async function open(params) {
    for (const name of config.album_sections) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = name;
      label.append(input, name);
      sectionsField.append(label);
    }
    albumDate.min = config.founding_year + "-01-01";
    albumDate.max = today;
    eventYear.min = config.founding_year;
    eventYear.max = today.slice(0, 4);
    eventYear.value = eventYear.max;
    for (let year = eventYear.valueAsNumber; year >= config.founding_year; year--) {
      albumYear.add(new Option(year, year));
    }

    const state = history.state;
    const albumId = params.get("album");
    const id = params.get("event");
    const existing = params.get("existing");
    const linked = albumId !== null || id !== null || existing !== null;
    if (!linked && state?.sub === sub) return restoreEntry(state);
    history.replaceState(linked ? { sub, view: "linked" } : null, "");
    fillPicker();
    if (albumId !== null) {
      try {
        await restoreAlbum(albumId);
        return;
      } catch (error) {
        if (location.href !== initialUrl) return;
        $("notice").textContent = error.message;
      }
    } else if (linked) {
      eventYear.value = params.get("year") || "";
      if ((id || existing) && eventYear.checkValidity()) {
        retry.onclick = () => history.state?.view === "linked" ? loadLinkedEvent({ id, existing }) : loadEvents();
        return loadLinkedEvent({ id, existing });
      }
      $("notice").textContent = "This upload link isn't available. Choose another event.";
      eventYear.value = eventYear.max;
    }
    showMode();
  }

  async function loadLinkedEvent(target) {
    const request = await loadEvents();
    if (!request || location.href !== initialUrl) return;
    const choice = findDestination(request, target);
    if (choice) return openLink(choice);
    $("notice").textContent = "This event isn't available. Choose another event.";
  }

  async function restoreAlbum(albumId) {
    if (!/^[a-f0-9]{32}$/.test(albumId)) throw new Error("This album link isn't valid. Ask for a new link.");
    const { folder_url, ...album } = await api("/api/album-links/" + albumId);
    if (location.href !== initialUrl) return;
    fillPicker({ draft: album });
    openLink({ album, title: album.name, folder_url });
  }

  function pickerState() {
    const state = { sub, year: eventYear.valueAsNumber, month: eventMonth.value, search: search.value };
    if ($("choose-new").checked) {
      state.draft = {
        name: albumName.value,
        sections: selectedSections(),
        date: albumDate.value,
        end_date: yearOnly.checked ? "" : albumEnd.value,
        yearOnly: yearOnly.checked,
        year: Number(albumYear.value),
      };
    }
    return state;
  }

  function fillPicker(state = {}) {
    const { year, month, search: text, draft } = state;
    eventYear.value = year ?? eventYear.max;
    if (!eventYear.validity.valid) eventYear.value = eventYear.max;
    const filtersChanged = eventMonth.value !== month || search.value !== text;
    eventMonth.value = month || "";
    if (eventMonth.selectedIndex < 0) eventMonth.value = "";
    search.value = typeof text === "string" ? text : "";
    if (filtersChanged && eventRequest?.events && eventRequest.year === year) renderEvents();

    $(draft ? "choose-new" : "choose-existing").checked = true;
    if (!draft && state.sub === sub) return; // Browsing existing events leaves the other form untouched.
    albumName.value = typeof draft?.name === "string" ? draft.name : "";
    albumDate.value = draft?.date || "";
    albumEnd.value = draft?.end_date || "";
    showEndDate(Boolean(albumEnd.value) && albumEnd.value !== albumDate.value);
    albumEnd.min = albumDate.value;
    albumYear.value = draft?.year ?? eventYear.max;
    yearOnly.checked = draft?.yearOnly === true || draft?.date === null;
    const sections = Array.isArray(draft?.sections) ? draft.sections : [];
    const invalid = sections.some(name => !config.album_sections.includes(name))
      || (sections.length > 1 && sections.includes("Whole Group"));
    for (const input of sectionsField.elements) input.checked = !invalid && sections.includes(input.value);
  }

  $("destination-chooser").oninput = ({ target }) => {
    if ($("workspace").hidden) return;
    if (target !== albumName) $("notice").textContent = "";
    history.replaceState(pickerState(), "", chooserUrl);
  };

  function matchesDestination(choice, { id, existing }) {
    return id ? choice?.id === id : existing && choice?.existing === existing;
  }

  function findDestination(request, target) {
    const matches = event => matchesDestination(event, target);
    return request.events.find(matches) ?? request.undated.find(matches);
  }

  async function restoreEntry(state) {
    const { target, draft } = state;
    const restoringMatch = target && draft;
    if (!restoringMatch) fillPicker(state);
    if (!state.view) return showMode();
    let choice;
    if (target && Number.isInteger(target.year)) {
      if (!restoringMatch) showPanels();
      else if (newAlbumPanel.hidden) eventYear.value = target.year;
      const request = await loadEvents(target.year);
      if (history.state !== state) return;
      if (restoringMatch) fillPicker(state);
      if (!request) {
        history.replaceState(pickerState(), "");
        if (!draft && target.year === eventYear.valueAsNumber) return;
        $("notice").textContent = status.firstChild?.textContent;
        return showChooser();
      }
      choice = findDestination(request, target);
    } else if (!target && draft) {
      choice = readAlbum();
    }
    if (choice) {
      lastChoice = choice;
      return showSummary(choice);
    }
    $("notice").textContent = "This event isn't available. Choose another event.";
    history.replaceState(pickerState(), "");
    showChooser();
  }

  function showPanels() {
    const newAlbum = $("choose-new").checked;
    $("existing-event-panel").hidden = newAlbum;
    newAlbumPanel.hidden = !newAlbum;
  }

  function showMode() {
    showPanels();
    if (!newAlbumPanel.hidden) return editAlbum();
    lookup = null;
    panel.hidden = true;
    return loadEvents();
  }

  let startTimer;
  let startsAt;
  let firstDay, lastDay;
  function selectDestination(choice) {
    selected = choice;
    rejectedView = undefined;
    share.hidden = !choice || (!choice.id && !config.uploads_enabled);
    linkStatus.textContent = "";
    startsAt = Date.parse(choice?.startsAt);
    firstDay = choice?.startsAt ? londonDate.format(startsAt) : choice?.album?.date;
    lastDay = choice?.endsAt ? londonDate.format(new Date(choice.endsAt)) : choice?.album?.end_date;
    clearTimeout(startTimer);
    function updateStart() {
      const remaining = startsAt - Date.now();
      $("event-warning").textContent =
        remaining > 0 ? `You can upload photos from ${startFormat.format(startsAt)}.` : "";
      if (remaining > 0) startTimer = setTimeout(updateStart, Math.min(remaining, 86400000));
      onChange();
    }
    updateStart();
  }

  function destinationState({ id, existing, year, album }, view, state = pickerState()) {
    if (album) return { ...state, view, draft: album };
    return { ...state, view, target: { id, existing, year } };
  }

  function chooseDestination(choice) {
    const state = pickerState();
    history.replaceState(state, "", chooserUrl);
    lastChoice = choice;
    history.pushState(destinationState(choice, "event", state), "");
    $("notice").textContent = "";
    showSummary(choice);
  }

  function showSummary(choice) {
    touched.clear();
    selectDestination(choice);
    $("destination-summary").hidden = false;
    $("destination-chooser").hidden = true;
    $("destination-title").textContent = choice.title;
    const { album, startsAt, endsAt } = choice;
    const names = (album ?? choice).sections.join(" · ");
    let when = album?.year ?? choice.year;
    if (album?.date || startsAt) {
      const start = new Date(album?.date || startsAt);
      const end = new Date(album?.end_date || endsAt);
      when = end > start ? fullDate.formatRange(start, end) : fullDate.format(start);
    }
    $("destination-details").textContent = (names || "Whole Group") + " · " + when;
    change.focus();
  }

  function showChooser() {
    $("destination-summary").hidden = true;
    selectDestination(null);
    $("destination-chooser").hidden = false;
    showMode();
    const field = newAlbumPanel.hidden ? search : albumName;
    field.focus();
  }

  change.onclick = () => {
    if (history.state?.view === "event") return history.back();
    if (selected === linkedChoice) history.pushState(pickerState(), "", chooserUrl);
    else history.replaceState(pickerState(), "", chooserUrl);
    showChooser();
  };

  function restore(state, hasPendingPhotos) {
    if (state && state.sub !== sub) return location.reload();
    const view = state?.view;
    if (selected && view && (view === "batch" || view === rejectedView)) return;
    const choice = view === "linked" ? linkedChoice : view === "event" ? lastChoice : null;
    if (choice && choice === selected) return;
    if (change.disabled) {
      // A batch in progress must stay with its original event, including on Retry.
      if (selected === linkedChoice) history.replaceState({ sub, view: "linked" }, "", initialUrl);
      else history.replaceState(destinationState(selected, "locked"), "", chooserUrl);
      return;
    }
    if (view === "linked" && !linkedChoice && !hasPendingPhotos) return location.reload();
    if (choice) return showSummary(choice);
    if (view === "event") return restoreEntry(history.state);
    if (view) history.replaceState(pickerState(), "", chooserUrl);
    else if (state) fillPicker(state);
    showChooser();
  }

  function openLink(choice) {
    linkedChoice = choice;
    showSummary(choice);
  }

  retry.onclick = () => loadEvents();

  let eventRequest;
  function loadEvents(year = eventYear.valueAsNumber) {
    if (eventRequest?.year === year && Date.now() < eventRequest.refreshAt) {
      if (eventRequest.needsPosition) positionEvents();
      return eventRequest.pending;
    }
    if (retry.matches(":focus-visible")) search.focus();
    jumpToday.hidden = true;
    list.replaceChildren();
    if (!Number.isInteger(year) || year < config.founding_year || year > Number(eventYear.max)) {
      eventRequest = null;
      status.role = "alert";
      status.textContent = `Enter a year between ${config.founding_year} and ${eventYear.max}.`;
      return;
    }
    const request = { year, refreshAt: Date.now() + REFRESH_AFTER };
    eventRequest = request;
    status.role = "status";
    status.textContent = "Loading events...";
    request.pending = fetchEvents(request);
    return request.pending;
  }

  async function fetchEvents(request) {
    const { year } = request;
    let data;
    try {
      data = await api("/api/events?year=" + year);
    } catch (error) {
      if (request !== eventRequest) return;
      eventRequest = null;
      status.role = "alert";
      status.textContent = error.generic ? "We couldn't load the events." : error.message;
      if (error.status === 403) return;
      retry.hidden = false;
      status.append(" ", retry);
      return;
    }
    if (request !== eventRequest) return;
    request.events = data.events.filter(event => event.startsAt).reverse();
    for (const event of request.events) event.year = year;
    request.undated = data.events.filter(event => !event.startsAt);
    request.undated.sort((a, b) => a.title.localeCompare(b.title, "en-GB"));
    renderEvents();
    return request;
  }

  function eventRow(event, start) {
    const end = new Date(event.endsAt);
    let sections = event.sections.join(" · ") || "Whole Group";
    const button = $("event-row").content.firstElementChild.cloneNode(true);
    button.onclick = () => chooseDestination(event);
    button.querySelector("strong").textContent = event.title;
    if (start) {
      const parts = dateFormat.formatToParts(start);
      button.querySelector(".event-date span").textContent = parts.find((p) => p.type === "day").value;
      button.querySelector(".event-date small").textContent = parts.find((p) => p.type === "month").value;
      if (end > start && fullDate.format(start) !== fullDate.format(end))
        sections += " · " + dateFormat.formatRange(start, end);
    } else {
      button.querySelector(".event-date").remove();
    }
    button.querySelector(".event-info small").textContent = sections;
    return button;
  }

  const divider = document.createElement("div");
  divider.className = "event-divider";
  divider.textContent = "Today · " + dateFormat.format(now);
  divider.tabIndex = -1;
  const jumpToday = $("jump-today");
  jumpToday.onclick = () => divider.focus();

  const undated = document.createElement("div");
  const heading = document.createElement("h3");
  heading.id = "undated-heading";
  heading.className = "event-divider";
  heading.textContent = "Undated";

  function eventButton(event, start) {
    const button = eventRow(event, start);
    if (!start) button.setAttribute("aria-describedby", heading.id);
    button.dataset.search = (event.title + " " + (event.sections.join(" ") || "Whole Group")).toLowerCase();
    return button;
  }

  function renderEvents() {
    const renderTime = Date.now();
    const { year } = eventRequest;
    const month = eventMonth.value;
    const selectedMonth = year + "-" + month;
    const showToday = year === Number(eventYear.max) && (!month || month === today.slice(5, 7));
    list.replaceChildren(divider);
    const dated = month === "undated" ? [] : eventRequest.events;
    for (const event of dated) {
      const start = new Date(event.startsAt);
      const date = londonDate.format(start);
      const ongoing = showToday && date < today && Date.parse(event.endsAt) > renderTime;
      if (month) {
        const end = event.endsAt ? londonDate.format(new Date(event.endsAt)) : date;
        if (date.slice(0, 7) > selectedMonth || end.slice(0, 7) < selectedMonth) continue;
      }
      list.insertBefore(eventButton(event, start), date < today && !ongoing ? divider : null);
    }
    if (!showToday) divider.remove();
    undated.replaceChildren(heading);
    if ((!month || month === "undated") && eventRequest.undated.length) {
      for (const event of eventRequest.undated) undated.append(eventButton(event, null));
      list.append(undated);
    }
    filterEvents();
  }

  function filterEvents() {
    const words = search.value.trim().toLowerCase().split(/\s+/);
    for (const button of list.querySelectorAll(".event")) {
      button.hidden = !words.every((word) => button.dataset.search.includes(word));
    }
    const dated = list.querySelector(":scope > .event:not([hidden])");
    undated.hidden = !undated.querySelector(".event:not([hidden])");
    divider.hidden = !divider.isConnected || !dated;
    list.hidden = !dated && undated.hidden;
    const message = list.hidden ? emptyMessage() : "";
    if (status.textContent !== message) status.textContent = message;
    jumpToday.hidden = list.hidden || divider.hidden;
    if (!list.hidden) requestAnimationFrame(positionEvents);
  }

  function emptyMessage() {
    if (!eventRequest.events.length && !eventRequest.undated.length)
      return "No events found for this year. Try another year.";
    if (eventMonth.value && search.value.trim())
      return "No events found. Try All months or a different search term.";
    if (eventMonth.value) return "No events found. Try All months to search the whole year.";
    return "No events found. Try a different search term.";
  }

  function positionEvents() {
    if (!eventRequest) return;
    eventRequest.needsPosition = !list.clientHeight;
    if (eventRequest.needsPosition) return;
    list.scrollTop = divider.hidden ? 0 : divider.offsetTop - (list.clientHeight - divider.offsetHeight) / 2;
  }

  eventYear.onchange = () => loadEvents();
  eventMonth.onchange = () => {
    if (eventRequest?.events) renderEvents();
  };
  search.oninput = () => {
    if (eventRequest?.events) filterEvents();
  };
  $("choose-existing").onchange = showMode;
  $("choose-new").onchange = showMode;
  albumName.oninput = updateDraft;
  // Show the section error while typing so it cannot shift the next click target on blur.
  albumDate.oninput = () => {
    if (!sectionsField.querySelector(":checked")) updateDraft();
  };
  albumDate.onchange = editAlbum;
  albumEnd.oninput = updateDraft;
  // Editing individual date segments can change validity without firing input.
  albumEnd.onkeyup = () => {
    if (!albumEnd.value) updateDraft();
  };
  toggleEnd.onclick = () => {
    const show = $("end-field").hidden;
    showEndDate(show);
    if (show) albumEnd.focus();
    else history.replaceState(pickerState(), "", chooserUrl);
    updateDraft();
  };
  albumYear.onchange = editAlbum;
  yearOnly.onchange = editAlbum;

  sectionsField.oninput = ({ target }) => {
    for (const input of sectionsField.elements) {
      if (input === target) continue;
      if (target.value === "Whole Group" || input.value === "Whole Group") input.checked = false;
    }
    editAlbum();
  };

  function showEndDate(show) {
    if (!show) albumEnd.value = "";
    $("end-field").hidden = !show;
    $("date-label").textContent = show ? "Start date" : "Event date";
    toggleEnd.textContent = show ? "Remove end date" : "Add end date";
    toggleEnd.ariaExpanded = String(show);
  }

  function selectedSections() {
    return Array.from(sectionsField.querySelectorAll(":checked"), input => input.value);
  }

  const touched = new Set();
  // A focus change during mousedown must not move the target before the click.
  let pressing = false;
  newAlbumPanel.onmousedown = () => {
    pressing = true;
    setTimeout(() => { pressing = false; });
  };
  newAlbumPanel.onclick = () => {
    pressing = false;
    if (!selected) updateDraft();
  };

  newAlbumPanel.addEventListener("focusout", ({ target, relatedTarget }) => {
    if (matchingEvents.contains(relatedTarget)) return;
    const field = target.closest("#album-sections, #album-name, #album-date");
    if (field && !field.contains(relatedTarget)) touched.add(field);
    if (!pressing) updateDraft();
  });

  function readAlbum() {
    const sections = selectedSections();
    const name = albumName.value.trim();
    const date = yearOnly.checked ? null : albumDate.value;
    const nameError = eventNameError(name);
    const detailsEntered = name && (date || yearOnly.checked);
    const missingSection = !sections.length && (touched.has(sectionsField) || detailsEntered);
    albumError(albumName, nameError);
    albumError(sectionsField, missingSection ? "Choose a section." : "");
    albumError(albumDate, startDateError());
    albumError(albumEnd, endDateError());

    if (!name || nameError || name.length > albumName.maxLength || !sections.length) return null;
    if (date === null && !albumYear.value) return null;
    if (date !== null && (!albumDate.validity.valid || !albumEnd.validity.valid)) return null;
    const year = date ? Number(date.slice(0, 4)) : Number(albumYear.value);
    const album = { name, sections, year, date };
    if (date) album.end_date = albumEnd.value || date;
    return { album, title: name };
  }

  function eventNameError(name) {
    if (!name && touched.has(albumName)) return "Enter an event name.";
    const invalid = name.match(/[/\\:*?"<>|]/);
    if (invalid?.[0] === '"') return "Remove double quotation marks from the event name.";
    if (invalid) return `Remove "${invalid[0]}" from the event name.`;
    if (/[\x00-\x1f]/.test(name)) return "The event name contains a hidden character. Try typing it again.";
    if (name.endsWith(".")) return "Remove the full stop at the end of the event name.";
    if (yearOnly.checked && /^\d{4}-\d{2}-\d{2} /.test(name)) return "Leave the date out of the event name.";
    return "";
  }

  function startDateError() {
    if (yearOnly.checked || albumDate.validity.valid || albumDate.matches(":focus-within")) return "";
    if (albumDate.validity.rangeUnderflow) return `Choose a date in ${config.founding_year} or later.`;
    if (albumDate.validity.rangeOverflow) return "Choose a date that isn't in the future.";
    if (!touched.has(albumDate) && !albumEnd.value) return "";
    return $("end-field").hidden ? "Enter the event date." : "Enter the start date.";
  }

  function endDateError() {
    if (yearOnly.checked || albumEnd.validity.valid) return "";
    if (albumDate.matches(":focus-within") || albumEnd.matches(":focus-within")) return "";
    if (albumEnd.validity.rangeUnderflow) return "End date must be on or after the start date.";
    return "Enter a valid end date.";
  }

  function albumError(field, message) {
    const error = $(field.getAttribute("aria-errormessage"));
    field.ariaInvalid = String(Boolean(message));
    if (error.textContent !== message) error.textContent = message;
  }

  let lookup;
  function editAlbum() {
    const byYear = yearOnly.checked;
    albumDates.hidden = byYear;
    albumDates.disabled = byYear;
    if (byYear) showEndDate(false);
    albumEnd.min = albumDate.value;
    $("year-field").hidden = !byYear;
    albumYear.disabled = !byYear;

    const hasSection = sectionsField.querySelector(":checked");
    if (!config.uploads_enabled || !hasSection || !(byYear ? albumYear : albumDate).validity.valid) {
      lookup = null;
      panel.hidden = true;
      updateDraft();
      return;
    }
    const query = byYear ? "year=" + albumYear.value : "day=" + albumDate.value;
    if (lookup?.query === query && Date.now() < lookup.refreshAt) {
      if (lookup.matches) renderMatches(lookup.matches);
      updateDraft();
      return;
    }
    return findMatches(query);
  }

  function updateDraft() {
    const album = readAlbum()?.album;
    $("folder-preview").hidden = !album;
    updateConfirmation();
    if (album) {
      const { date, name, sections } = album;
      const label = date ? `${date} ${name}` : name;
      $("folder-name").value = `${label} (${sectionList.format(sections)})`;
    }
  }

  function updateConfirmation() {
    const hasMatches = !panel.hidden && matchingEvents.childElementCount > 0;
    const style = hasMatches ? "secondary" : "primary";
    if (confirmEvent.className !== style) {
      confirmEvent.className = style;
      confirmEvent.textContent = hasMatches ? "Confirm as a new event" : "Confirm event";
    }
    confirmEvent.disabled = $("folder-preview").hidden || (lookup && !lookup.matches);
  }

  confirmEvent.onclick = () => {
    const draft = readAlbum();
    if (draft) chooseDestination(draft);
  };

  async function findMatches(query) {
    const request = { query, refreshAt: Date.now() + REFRESH_AFTER };
    lookup = request;
    matchingEvents.replaceChildren();
    matchStatus.role = "status";
    matchStatus.textContent = "Checking for existing events...";
    panel.hidden = false;
    updateDraft();
    try {
      request.matches = (await api("/api/album-matches?" + query)).matches;
    } catch (error) {
      if (lookup !== request) return;
      $("notice").textContent = "";
      matchStatus.role = "alert";
      matchStatus.textContent = error.message;
      lookup = null;
      updateConfirmation();
      return;
    }
    if (lookup !== request) return;
    renderMatches(request.matches);
    updateConfirmation();
  }

  function renderMatches(matches) {
    const sections = selectedSections();
    const wholeGroup = sections.includes("Whole Group");
    matchingEvents.replaceChildren();
    for (const match of matches) {
      const shared = match.sections.some((name) => name === "Whole Group" || sections.includes(name));
      if (!wholeGroup && match.sections.length && !shared) continue;
      matchingEvents.append(eventRow(match, match.startsAt ? new Date(match.startsAt) : null));
    }
    panel.hidden = !matchingEvents.childElementCount;
    matchStatus.textContent = "Select an existing event";
  }

  function canShare(destination) {
    return selected === destination && !share.hidden;
  }

  share.onclick = async () => {
    if (share.ariaDisabled === "true") return;
    const destination = selected;
    const url = new URL("/photos/", location.origin);
    share.ariaDisabled = "true";
    linkStatus.role = "status";
    linkStatus.textContent = "";
    try {
      const { album, id, existing, year } = destination;
      const params = album
        ? { album: (await api("/api/album-links", album)).id }
        : id ? { event: id, year } : { existing, year };
      if (!canShare(destination)) return;
      url.search = new URLSearchParams(params);
      await shareLink(url.href, destination);
    } catch (error) {
      if (canShare(destination)) {
        linkStatus.role = "alert";
        linkStatus.textContent = error.message;
      }
    } finally {
      share.ariaDisabled = "false";
    }
  };

  async function shareLink(url, destination) {
    if (navigator.share) {
      try {
        await navigator.share({ title: "Upload photos", url });
        return;
      } catch (error) {
        if (error.name === "AbortError") return;
      }
    }
    if (!canShare(destination)) return;
    try {
      await navigator.clipboard.writeText(url);
      if (canShare(destination)) linkStatus.textContent = "Link copied";
    } catch {
      if (canShare(destination)) window.prompt("Copy this upload link", url);
    }
  }

  function clearAlbumCache() {
    eventRequest = null;
    lookup = null;
  }

  return {
    open,
    invalidateAlbums(status) {
      rejectedView = history.state?.view;
      if (selected.existing || (selected.id && status === 404)) {
        share.hidden = true;
        linkStatus.textContent = "";
        if (matchesDestination(lastChoice, selected)) lastChoice = undefined;
        if (matchesDestination(linkedChoice, selected)) linkedChoice = undefined;
      }
      clearAlbumCache();
    },
    restore,
    setFolder(url) {
      if (selected.folder_url === url) return;
      selected.folder_url = url;
      clearAlbumCache();
    },
    outsideEvent(day) {
      if (!day || !selected) return false;
      if (!firstDay) return Number(day.slice(0, 4)) !== (selected.album ?? selected).year;
      return day < firstDay || (!!lastDay && day > lastDay);
    },
    get future() { return startsAt > Date.now(); },
    get selected() { return selected; },
  };
}
