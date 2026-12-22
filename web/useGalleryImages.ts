import { useEffect, useRef, useState } from 'react'
import { archivedImage, message } from './api'

type GalleryImage = { path: string; src?: string; managed?: string; error?: string; retrying?: boolean }

// One gallery owns its object URLs. First reads remain serial; only an explicit
// retry rereads a failed path, without invalidating any successful siblings.
export function useGalleryImages(docId: string, paths: string[]) {
  const [items, setItems] = useState<GalleryImage[]>([])
  const retry = useRef<((path: string) => void) | undefined>(undefined)
  useEffect(() => {
    let live = true
    const urls: string[] = [], failed = new Set<string>()
    async function read(path: string, replace = false) {
      let item: GalleryImage
      try {
        const { blob, managed } = await archivedImage(docId, path)
        if (!live) return
        const src = URL.createObjectURL(blob)
        urls.push(src)
        item = { path, src, managed }
      } catch (error) {
        if (!live) return
        failed.add(path)
        item = { path, error: message(error) }
      }
      setItems(old => replace ? old.map(i => i.path === path ? item : i) : [...old, item])
    }
    retry.current = path => {
      if (!failed.delete(path)) return // Reject pending, unknown or already healthy targets.
      setItems(old => old.map(i => i.path === path ? { ...i, retrying: true } : i))
      void read(path, true)
    }
    setItems([])
    void (async () => { for (const path of paths) { if (!live) break; await read(path) } })()
    return () => {
      live = false
      retry.current = undefined
      urls.forEach(src => URL.revokeObjectURL(src))
    }
  }, [docId, paths])
  return { items, retry: (path: string) => retry.current?.(path) }
}
