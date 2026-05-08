import { API_BASE_URL } from '../../../config/api'

export type FurnitureCatalogItem = {
  id: string
  file: string
  label: string
  url: string
}

export function furnitureModelUrl(file: string): string {
  return `${API_BASE_URL}/api/furniture-model/${encodeURIComponent(file)}`
}

export async function fetchFurnitureCatalog(): Promise<FurnitureCatalogItem[]> {
  const res = await fetch(`${API_BASE_URL}/api/furniture-models`)
  if (!res.ok) return []
  const data: unknown = await res.json()
  const obj = data as { items?: { id: string; file: string; label: string }[] }
  const items = obj.items ?? []
  return items.map((it) => ({
    id: it.id,
    file: it.file,
    label: it.label,
    url: furnitureModelUrl(it.file),
  }))
}
