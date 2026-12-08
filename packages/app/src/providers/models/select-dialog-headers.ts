const fade = (distance: number) => String(Math.round(Math.max(0, Math.min(1, distance / 16)) * 1000) / 1000)

export function createModelHeaderFade(viewport: HTMLElement) {
  const headers = Array.from(viewport.querySelectorAll<HTMLElement>('[data-slot="search-list-header"]'), (header) => ({
    header,
    label: header.querySelector<HTMLElement>('[data-slot="model-dialog-header-label"]'),
    row: header.nextElementSibling,
  }))

  let stuck = -1

  const reset = () => {
    const previous = headers[stuck]
    previous?.header.removeAttribute("data-stuck")
    previous?.header.style.removeProperty("--model-dialog-header-fade")
    previous?.label?.style.removeProperty("opacity")
    stuck = -1
  }

  const update = () => {
    if (headers.length === 0) return
    const origin = viewport.getBoundingClientRect().top
    let low = 0
    let high = headers.length

    // Sticky headers remain in order, including those piled up at the top of the viewport.
    while (low < high) {
      const middle = Math.floor((low + high) / 2)

      if (headers[middle].header.getBoundingClientRect().top - origin < 0.5) low = middle + 1
      else high = middle
    }

    const index = low - 1
    const current = headers[index]
    const next = headers[low]
    const label = current?.label

    const opacity =
      label && next?.label
        ? fade(
            next.header.getBoundingClientRect().top -
              origin +
              next.label.offsetTop -
              label.offsetTop -
              label.offsetHeight,
          )
        : "1"

    const gradient = current?.row
      ? fade(current.header.offsetHeight + 4 - (current.row.getBoundingClientRect().top - origin))
      : "0"

    // Only the frontmost stuck label can be covered by an approaching header.
    if (index !== stuck) {
      reset()
      stuck = index
      current?.header.setAttribute("data-stuck", "")
    }

    label?.style.setProperty("opacity", opacity)
    current?.header.style.setProperty("--model-dialog-header-fade", gradient)
  }

  return { update, reset }
}
