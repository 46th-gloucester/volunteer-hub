export async function api(path, body, access) {
  const options = { signal: AbortSignal.timeout(60_000) };
  if (body !== undefined) {
    options.method = "POST";
    options.headers = { "Content-Type": "application/json" };
    if (access) options.headers["X-Upload-Access"] = access;
    options.body = JSON.stringify(body);
  }

  let response;
  let data;
  try {
    response = await fetch(path, options);
    data = await response.json();
    if (response.ok) return data;
  } catch (cause) {
    if (cause.name === "TimeoutError") throw new Error("The request timed out.", { cause });
    if (cause instanceof TypeError) throw new Error("Check your connection.", { cause });
    if (!(cause instanceof SyntaxError) || !response) throw cause;
  }

  const detail = errorMessage(response.status, data?.detail);
  const error = new Error(detail ?? "Something went wrong. Please try again later.");
  error.generic = !detail;
  error.retryAfter = Number(response.headers.get("Retry-After"));
  error.status = response.status;
  error.accessExpired = response.status === 403 && response.headers.get("X-Upload-Access") === "expired";
  throw error;
}

export async function photoRequest(path, body, access) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await api(path, body, access);
    } catch (error) {
      const interrupted = error.cause instanceof TypeError || error.cause?.name === "TimeoutError";
      if (attempt === 2 || (!interrupted && ![408, 500, 502, 503, 504].includes(error.status))) throw error;
      await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 1000));
    }
  }
}

function errorMessage(status, detail) {
  if (status === 401) return "Sign-in expired. Sign in again in another tab.";
  if (typeof detail === "string" && detail) return detail;
  if (status !== 422) return;

  const first = detail?.[0];
  if (first?.type === "value_error" && typeof first.msg === "string")
    return first.msg.replace(/^Value error, /, "");
  return "Check your selection.";
}
