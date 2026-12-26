// The page is dark, so the design page in its frame (the same origin) is dark too. A theme that
// the reader chose on a design page stays.
for (const frame of document.querySelectorAll('iframe.design-frame')) {
  const dark = () => {
    const root = frame.contentDocument?.documentElement
    if (root) root.dataset.theme ??= 'dark'
  }
  dark()
  frame.addEventListener('load', dark)
}
