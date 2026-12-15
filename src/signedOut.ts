/**
 * Signed out / session expired (Rohit, 15 Dec): an API call answered 401 "Sign in required." is shown as
 * "Sign in again" everywhere, and a small notice offers the way back to the login page.
 */
const MESSAGE = "Sign in again to use this. Your notes are safe on this device.";

function notice() {
  if (document.querySelector("[data-testid=signin-notice]")) return;
  const box = document.createElement("div");
  box.className = "signin-notice";
  box.dataset.testid = "signin-notice";
  box.setAttribute("role", "status");
  const text = document.createElement("span");
  text.textContent = "You're signed out.";
  const link = document.createElement("a");
  link.href = "/login?next=" + encodeURIComponent(location.pathname + location.search);
  link.textContent = "Sign in again";
  link.dataset.testid = "signin-again";
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "×";
  close.setAttribute("aria-label", "Hide");
  close.onclick = () => box.remove();
  box.append(text, link, close);
  document.body.appendChild(box);
}

export function watchSignedOut() {
  const original = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const response = await original(input, init);
    if (response.status !== 401) return response;
    const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
    if (!/\/api\//.test(url)) return response;
    const data = (await response.clone().json().catch(() => null)) as { message?: string } | null;
    if (data?.message !== "Sign in required.") return response;
    notice();
    const headers = new Headers(response.headers);
    headers.set("content-type", "application/json");
    return new Response(JSON.stringify({ ...data, message: MESSAGE }), { status: 401, statusText: response.statusText, headers });
  };
}
