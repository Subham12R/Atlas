import React, { useEffect, useState } from 'react'

interface LockScreenProps {
  onUnlock: () => void
}

export default function LockScreen({ onUnlock }: LockScreenProps): React.JSX.Element {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  // A signed-in profile only needs its password; email login is for signed-out accounts.
  const [signedInName, setSignedInName] = useState<string | null | undefined>(undefined)

  useEffect(() => {
    window.api.getProfile().then(
      (profile) => setSignedInName(profile.name || null),
      () => setSignedInName(null)
    )
  }, [])

  const handleUnlock = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!password) return
    setError(null)
    setChecking(true)
    try {
      if (await window.api.verifyAppPassword(password)) {
        onUnlock()
      } else {
        setError('Incorrect password.')
      }
    } catch (err) {
      console.error(err)
      setError('Could not check the password.')
    } finally {
      setChecking(false)
    }
  }

  const handleLogin = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!email || !password) return
    setError(null)
    setChecking(true)
    try {
      const ok = await window.api.loginUser(email.trim().toLowerCase(), password)
      if (ok) {
        onUnlock()
      } else {
        setError('Invalid email or password.')
      }
    } catch (err) {
      console.error(err)
      setError('An error occurred during login.')
    } finally {
      setChecking(false)
    }
  }

  const handleRegister = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!name.trim() || !email.trim() || !password || !confirmPassword) return
    if (!email.includes('@')) {
      setError('Please enter a valid email address.')
      return
    }
    if (password.length < 4) {
      setError('Password must be at least 4 characters.')
      return
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }

    setError(null)
    setChecking(true)
    try {
      const ok = await window.api.registerUser({
        email: email.trim().toLowerCase(),
        name: name.trim(),
        password,
        avatarDataUrl: null
      })
      if (ok) {
        onUnlock()
      } else {
        setError('Email address is already registered.')
      }
    } catch (err) {
      console.error(err)
      setError('An error occurred during account creation.')
    } finally {
      setChecking(false)
    }
  }

  if (signedInName === undefined) return <div className="h-full w-full bg-[#FFFFFF] dark:bg-background" />

  if (signedInName) {
    return (
      <div className="h-full w-full flex items-center justify-center bg-[#FFFFFF] dark:bg-background select-none">
        <form onSubmit={handleUnlock} className="w-full max-w-sm flex flex-col items-center gap-6 px-6">
          <div className="text-center space-y-1">
            <h1 className="text-2xl font-bold tracking-tight text-[#27272A] dark:text-foreground">
              Welcome back, {signedInName}
            </h1>
            <p className="text-xs text-[#71717A] dark:text-muted-foreground">
              Enter your app password to open Atlas
            </p>
          </div>
          <div className="w-full flex flex-col gap-3">
            <input
              autoFocus
              type="password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value)
                setError(null)
              }}
              placeholder="Password"
              aria-label="App password"
              className="w-full h-10 rounded-xl px-3.5 bg-[#F4F4F5] dark:bg-muted text-sm font-medium text-[#27272A] dark:text-foreground outline-none focus:ring-1 focus:ring-[#71717A] dark:focus:ring-muted-foreground transition-all"
            />
            {error && (
              <p role="alert" className="text-xs text-[#E0533C] dark:text-[#F87171] mt-1 font-semibold">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={checking || !password}
              className="w-full h-10 mt-2 rounded-xl bg-[#27272A] dark:bg-foreground text-white dark:text-card text-sm font-semibold hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {checking ? 'Unlocking...' : 'Unlock'}
            </button>
          </div>
        </form>
      </div>
    )
  }

  return (
    <div className="h-full w-full flex items-center justify-center bg-[#FFFFFF] dark:bg-background select-none">
      <div className="w-full max-w-sm flex flex-col items-center gap-6 px-6">
        <div className="text-center space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-[#27272A] dark:text-foreground">
            {mode === 'login' ? 'Welcome Back' : 'Create Account'}
          </h1>
          <p className="text-xs text-[#71717A] dark:text-muted-foreground">
            {mode === 'login'
              ? 'Enter your credentials to access Atlas'
              : 'Fill in details to set up your profile'}
          </p>
        </div>

        <form
          onSubmit={mode === 'login' ? handleLogin : handleRegister}
          className="w-full flex flex-col gap-3"
        >
          {mode === 'register' && (
            <input
              autoFocus
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setError(null)
              }}
              placeholder="Full name"
              className="w-full h-10 rounded-xl px-3.5 bg-[#F4F4F5] dark:bg-muted text-sm font-medium text-[#27272A] dark:text-foreground outline-none focus:ring-1 focus:ring-[#71717A] dark:focus:ring-muted-foreground transition-all"
            />
          )}

          <input
            autoFocus={mode === 'login'}
            type="email"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value)
              setError(null)
            }}
            placeholder="Email address"
            className="w-full h-10 rounded-xl px-3.5 bg-[#F4F4F5] dark:bg-muted text-sm font-medium text-[#27272A] dark:text-foreground outline-none focus:ring-1 focus:ring-[#71717A] dark:focus:ring-muted-foreground transition-all"
          />

          <input
            type="password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value)
              setError(null)
            }}
            placeholder="Password"
            className="w-full h-10 rounded-xl px-3.5 bg-[#F4F4F5] dark:bg-muted text-sm font-medium text-[#27272A] dark:text-foreground outline-none focus:ring-1 focus:ring-[#71717A] dark:focus:ring-muted-foreground transition-all"
          />

          {mode === 'register' && (
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value)
                setError(null)
              }}
              placeholder="Confirm password"
              className="w-full h-10 rounded-xl px-3.5 bg-[#F4F4F5] dark:bg-muted text-sm font-medium text-[#27272A] dark:text-foreground outline-none focus:ring-1 focus:ring-[#71717A] dark:focus:ring-muted-foreground transition-all"
            />
          )}

          {error && (
            <p className="text-xs text-[#E0533C] dark:text-[#F87171] mt-1 font-semibold leading-relaxed">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={
              checking ||
              (mode === 'login'
                ? !email || !password
                : !name || !email || !password || !confirmPassword)
            }
            className="w-full h-10 mt-2 rounded-xl bg-[#27272A] dark:bg-foreground text-white dark:text-card text-sm font-semibold hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {checking
              ? checking && mode === 'login'
                ? 'Logging in...'
                : 'Creating account...'
              : mode === 'login'
                ? 'Log In'
                : 'Create Account'}
          </button>
        </form>

        <button
          onClick={() => {
            setMode(mode === 'login' ? 'register' : 'login')
            setError(null)
            setPassword('')
            setConfirmPassword('')
          }}
          className="text-xs font-semibold text-[#71717A] dark:text-muted-foreground hover:text-[#27272A] dark:hover:text-foreground transition-colors cursor-pointer"
        >
          {mode === 'login' ? "Don't have an account? Sign Up" : 'Already have an account? Log In'}
        </button>
      </div>
    </div>
  )
}
