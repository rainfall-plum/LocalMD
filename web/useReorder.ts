import { useEffect, useRef, useState, type DragEvent } from 'react'

export type Move = (from: string, to: string, after: boolean) => void

// No paths or file contents leave the page. Only an active drag in this
// instance can be accepted, even if a different window uses the same MIME type.
export function useReorder(axis: 'x' | 'y', move?: Move) {
  const source = useRef<{id: string; group: string} | null>(null)
  const [mark, setMark] = useState('')
  const enabled = !!move
  const mime = 'application/x-localmd-order'
  function clear() {
    source.current = null
    setMark('')
  }
  useEffect(() => {
    if (!enabled) return
    window.addEventListener('dragend', clear)
    window.addEventListener('drop', clear)
    return () => {
      window.removeEventListener('dragend', clear)
      window.removeEventListener('drop', clear)
    }
  }, [enabled])

  function after(e: DragEvent) {
    const box = e.currentTarget.getBoundingClientRect()
    return axis === 'y' ? e.clientY >= box.top + box.height / 2 : e.clientX >= box.left + box.width / 2
  }
  return (id: string, group: string) => {
    if (!move) return
    function accepts(e: DragEvent) {
      return source.current?.group === group && source.current.id !== id && e.dataTransfer.types.includes(mime)
    }
    return {
      draggable: true,
      'data-drop': mark === 'before:' + id ? 'before' : mark === 'after:' + id ? 'after' : undefined,
      onDragStart(e: DragEvent) {
        source.current = { id, group }
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData(mime, 'sort')
      },
      onDragOver(e: DragEvent) {
        if (!accepts(e)) { setMark(''); return }
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        setMark((after(e) ? 'after:' : 'before:') + id)
      },
      onDragLeave(e: DragEvent) {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setMark('')
      },
      onDrop(e: DragEvent) {
        if (!source.current || !accepts(e)) return
        e.preventDefault()
        move(source.current.id, id, after(e))
        clear()
      }
    }
  }
}
