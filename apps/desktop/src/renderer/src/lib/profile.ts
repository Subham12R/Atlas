import { useEffect, useState } from 'react'

export interface ProfileInfo { name: string; avatarDataUrl: string | null }

/** The local profile (name and optional photo), kept current when Settings saves it. */
export function useProfile(): ProfileInfo {
  const [profile, setProfile] = useState<ProfileInfo>({ name: '', avatarDataUrl: null })
  useEffect(() => {
    const load = (): void => { window.api?.getProfile?.().then(setProfile).catch(() => {}) }
    load()
    window.addEventListener('profile:updated', load)
    return () => window.removeEventListener('profile:updated', load)
  }, [])
  return profile
}
