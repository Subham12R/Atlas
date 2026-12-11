/** The user's default model (what new chats start with; 'auto' when unset) and favourites. */
const DEFAULT_KEY = 'atlas.defaultModel'
const FAVOURITES_KEY = 'atlas.favouriteModels'

export function getDefaultModel(): string {
  return localStorage.getItem(DEFAULT_KEY) || 'auto'
}

export function setDefaultModel(id: string): void {
  if (id === 'auto') localStorage.removeItem(DEFAULT_KEY)
  else localStorage.setItem(DEFAULT_KEY, id)
}

export function getFavouriteModels(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(FAVOURITES_KEY) || '[]')
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').slice(0, 30) : []
  } catch {
    return []
  }
}

export function toggleFavouriteModel(id: string): string[] {
  const current = getFavouriteModels()
  const next = current.includes(id) ? current.filter((f) => f !== id) : [...current, id]
  localStorage.setItem(FAVOURITES_KEY, JSON.stringify(next))
  return next
}
