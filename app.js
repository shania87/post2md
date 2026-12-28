import { resolve } from "./resolve.js";
import { SITES } from "./sites.js";
import { prefetch, shareOut, copyText } from "./share.js";

const $ = (id) => document.getElementById(id);
const labels = Object.values(SITES).map((site) => site.label);
const SUPPORTED = `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}`;
let current = null;
// The last loaded post, kept so toggling replies re-formats without refetching.
let loaded = null;
const formatOptions = () => ({ includeReplies: $("includeReplies").checked });
// Bumped on every run; a run whose number is no longer current drops its result.
let generation = 0;

function setStatus(message, kind = "") {
  $("status").textContent = message;
  $("status").className = kind;
}

function renderImages() {
  const grid = $("images");
  grid.replaceChildren();
  current.images.forEach((img, i) => {
    const fig = document.createElement("label");
    fig.className = "thumb" + (img.error ? " failed" : "");
    const pic = document.createElement("img");
    pic.src = img.url;
    pic.alt = `Image ${i + 1}`;
    pic.loading = "lazy";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = img.checked;
    box.addEventListener("change", () => { img.checked = box.checked; });
    const caption = document.createElement("span");
    caption.textContent = img.error ? `Image ${i + 1}: can't attach` : `Image ${i + 1}`;
    fig.append(pic, box, caption);
    grid.append(fig);
  });
  $("imagesBlock").hidden = current.images.length === 0;
}

async function run(...inputs) {
  const mine = ++generation;
  const stale = () => mine !== generation;
  current = null;
  loaded = null;
  $("result").hidden = true;
  $("handoff").hidden = true;
  const link = resolve(...inputs);
  if (!link) {
    setStatus(`No ${SUPPORTED} post link found in that.`, "error");
    return;
  }
  $("input").value = link.url;
  const site = SITES[link.site];

  if (site.handoff) {
    const h = site.handoff(link);
    $("handoffNote").textContent = h.note;
    $("handoffLink").href = h.href;
    $("handoffLink").textContent = h.label;
    $("handoff").hidden = false;
    setStatus("");
    return;
  }

  setStatus(`Loading ${site.label} post…`);
  let data;
  let result;
  try {
    data = await site.load(link);
    result = site.format(data, formatOptions());
  } catch (err) {
    if (stale()) return;
    setStatus(err.message || String(err), "error");
    $("handoffNote").textContent = "";
    $("handoffLink").href = link.url;
    $("handoffLink").textContent = `Open on ${site.label}`;
    $("handoff").hidden = false;
    return;
  }

  if (stale()) return;
  current = result;
  loaded = { site, data };
  $("markdown").value = result.markdown;
  renderImages();
  $("result").hidden = false;
  // Share stays off until downloads settle, or it would send whichever images happened to be ready.
  const pending = result.images.length > 0;
  $("share").disabled = pending;
  $("share").textContent = pending ? "Preparing images…" : "Share";
  setStatus("");
  await prefetch(result.images);
  if (stale()) return;
  $("share").disabled = false;
  $("share").textContent = "Share";
  renderImages();
}

$("form").addEventListener("submit", (event) => {
  event.preventDefault();
  const value = $("input").value.trim();
  if (!value) return;
  history.replaceState(null, "", `?u=${encodeURIComponent(value)}`);
  run(value);
});

// null where the browser has no such permission (Firefox, Safari): the query throws.
async function clipboardReadState() {
  try {
    return (await navigator.permissions.query({ name: "clipboard-read" })).state;
  } catch {
    return null;
  }
}

// Only fills the box; the user still taps Go. Stays hidden without the permission, because those
// browsers confirm every read with their own Paste popup, which a page can't turn off.
clipboardReadState().then((state) => {
  $("paste").hidden = !state || !navigator.clipboard?.readText;
});
$("paste").addEventListener("click", async () => {
  const before = $("input").value;
  try {
    const text = (await navigator.clipboard.readText()).trim();
    // The read can wait on a permission prompt; don't clobber what the user typed meanwhile.
    if ($("input").value !== before) return;
    if (!text) {
      setStatus("The clipboard is empty.", "error");
      return;
    }
    $("input").value = text;
    setStatus("");
  } catch (err) {
    const denied = await clipboardReadState() === "denied";
    // Not allowed but not denied means the user closed the browser's prompt; that's not a failure.
    if (err.name === "NotAllowedError" && !denied) return;
    $("input").focus();
    const help = denied
      ? " To turn the Paste button on, click the icon to the left of the address bar, open the site's permissions, allow Clipboard, then reload."
      : "";
    setStatus(`Clipboard access was blocked. Paste the link into the box yourself.${help}`, "error");
  }
});

$("includeReplies").addEventListener("change", () => {
  if (!current || !loaded) return;
  // Only the markdown changes; the image list (and any downloads in progress) stay as they are.
  current.markdown = loaded.site.format(loaded.data, formatOptions()).markdown;
  $("markdown").value = current.markdown;
});

$("share").addEventListener("click", async () => {
  if (!current) return;
  try {
    setStatus(await shareOut(current), "ok");
  } catch (err) {
    // AbortError means the user closed the share sheet; that's not a failure.
    if (err.name !== "AbortError") setStatus(`Share failed: ${err.message}`, "error");
  }
});

$("copy").addEventListener("click", async () => {
  if (!current) return;
  try {
    await copyText(current.markdown);
    setStatus("Markdown copied.", "ok");
  } catch (err) {
    $("markdown").select();
    setStatus("Copy was blocked. The text is selected; copy it by hand.", "error");
  }
});

// Share target and ?u= both arrive as query params. The X and Threads apps usually put the link in `text`.
const params = new URLSearchParams(location.search);
const incoming = ["u", "url", "text", "title"].map((key) => params.get(key)).filter(Boolean);
if (incoming.length) run(...incoming);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => { /* still works as a plain page */ });
}
