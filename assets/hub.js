// The only script: copy buttons, and looking again while waiting for a device. Every page works without it.
for (const button of document.querySelectorAll("[data-copy]")) {
  button.hidden = false;
  button.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(button.dataset.copy); button.textContent = "Copied"; }
    catch { button.textContent = "Select the text and copy it"; }
  });
}
if (document.querySelector("[data-refresh]")) setTimeout(() => location.reload(), 4000);
