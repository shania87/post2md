// Getting markdown and images out of the page and into the LLM app.

const MAX_FILES = 4;
const TIMEOUT_MS = 20000;

// Images are fetched as soon as the preview renders. navigator.share() needs a recent tap,
// and waiting for downloads after the tap can use that up.
export async function prefetch(images, fetchImpl = fetch) {
  await Promise.all(images.map(async (img, i) => {
    try {
      // A stalled image would otherwise keep Share disabled. Older browsers lack timeout(): no deadline there.
      const res = await fetchImpl(img.fetchUrl || img.url, { signal: AbortSignal.timeout?.(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const type = blob.type.split(";")[0].trim(); // drop MIME parameters, or they end up in the filename
      const ext = (type.split("/")[1] || "jpg").replace("jpeg", "jpg");
      img.file = new File([blob], `post2md-${img.tweetId}-${i + 1}.${ext}`, { type });
    } catch (err) {
      img.error = String(err.message || err);
    }
  }));
}

export async function copyText(text) {
  await navigator.clipboard.writeText(text);
}

// Returns what actually happened, so the page can say so.
export async function shareOut({ title, markdown, images }) {
  const files = images.filter((img) => img.checked && img.file).slice(0, MAX_FILES).map((img) => img.file);
  if (files.length && navigator.canShare?.({ text: markdown, files })) {
    // Some apps (the Claude Android app among them) keep the files and drop the text,
    // so the markdown also goes on the clipboard, ready to paste.
    // share() needs the tap's activation, so don't wait on the copy (a permission
    // prompt can outlast it). A blocked clipboard just means the message won't claim a copy.
    const copying = copyText(markdown).then(() => true, () => false);
    await navigator.share({ title, text: markdown, files });
    const copied = await copying;
    const shared = `Shared ${files.length} image${files.length > 1 ? "s" : ""}.`;
    return copied ? `${shared} Markdown copied too, paste it in if it's missing.` : shared;
  }
  if (navigator.share) {
    await navigator.share({ title, text: markdown });
    return files.length ? "This device can't share files, so only the text went." : "Shared text.";
  }
  await copyText(markdown);
  return "Sharing isn't available here. Markdown copied instead.";
}
