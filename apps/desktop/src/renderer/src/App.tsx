import { useEffect, useState } from 'react'
import { HashRouter, Route, Routes } from 'react-router-dom'
import { ThemeProvider } from 'next-themes'

import Home from '@/pages/Home'
import About from '@/pages/About'
import TitleBar from '@/components/TitleBar'
import Onboarding from '@/components/Onboarding'
import { cn } from '@/lib/utils'

interface Profile {
  name: string
  avatarDataUrl: string | null
}

function App(): React.JSX.Element {
  const [profile, setProfile] = useState<Profile | null>(null)

  useEffect(() => {
    window.api.getProfile().then(setProfile)
  }, [])

  useEffect(() => {
    const handleProfileUpdate = (): void => {
      window.api.getProfile().then((p) => {
        setProfile(p)
      })
    }
    window.addEventListener('profile:updated', handleProfileUpdate)
    return () => window.removeEventListener('profile:updated', handleProfileUpdate)
  }, [])

  const showOnboarding = profile !== null && !profile.name

  return (
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem={true}>
      <HashRouter>
        <div
          className={cn(
            'relative flex flex-col h-screen w-full bg-[#FFFFFF] text-[#27272A] dark:text-white transition-colors duration-200 overflow-hidden',
            showOnboarding ? 'dark:bg-background' : 'dark:bg-chrome'
          )}
        >
          {(!profile || showOnboarding) && <TitleBar transparent={showOnboarding} />}
          <div className="flex-1 overflow-hidden relative flex flex-col">
            {profile === null || showOnboarding ? null : (
              <Routes>
                <Route path="/" element={<Home />} />
                <Route path="/about" element={<><TitleBar /><About /></>} />
              </Routes>
            )}
          </div>
          {showOnboarding && (
            <Onboarding
              onComplete={(name, avatarUrl) => setProfile({ name, avatarDataUrl: avatarUrl })}
            />
          )}
        </div>
      </HashRouter>
    </ThemeProvider>
  )
}

export default App
