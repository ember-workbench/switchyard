import { modifier } from 'ember-modifier'

/**
 * The guide is dark, so a design page in a frame (the same origin) is dark too. A theme that the
 * reader chose on a design page stays.
 */
export default modifier((frame: HTMLIFrameElement) => {
  const dark = () => {
    const root = frame.contentDocument?.documentElement
    if (root) root.dataset['theme'] ??= 'dark'
  }
  frame.addEventListener('load', dark)
  return () => frame.removeEventListener('load', dark)
})
