/**
 * Put text on the clipboard, by whichever route the browser allows.
 *
 * The modern way is `navigator.clipboard.writeText`, and it is not
 * always there. It is undefined outside a secure context, it is refused
 * inside some embedded views, a permissions policy can switch it off,
 * and Safari drops the user gesture if anything is awaited before it —
 * so a button that only tries that one route is a button that does
 * nothing, silently, on somebody's machine and not on yours.
 *
 * So: the real API first, then the old `execCommand` route through a
 * hidden textarea, which works in every one of those cases. The caller
 * is told which happened, because "it copied" and "I could not copy, so
 * here is the text" are different things to say to somebody.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall through: a refusal here is exactly what the old route is for.
  }

  try {
    const area = document.createElement('textarea')
    area.value = text
    /*
     * Off-screen but focusable, and explicitly not `display: none` —
     * a hidden element cannot be selected, and an unselected textarea
     * copies nothing. `readOnly` stops the keyboard opening on a phone.
     */
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '-1000px'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    area.setSelectionRange(0, text.length)
    const copied = document.execCommand('copy')
    document.body.removeChild(area)
    return copied
  } catch {
    return false
  }
}
