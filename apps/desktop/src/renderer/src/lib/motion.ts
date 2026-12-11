import type { Transition } from 'motion/react'

/** Shared spring presets: one feel across the app. visualDuration is in seconds. */
export const spring = {
  /** Default for panels, cards and lists. */
  smooth: { type: 'spring', visualDuration: 0.38, bounce: 0.18 },
  /** Buttons, chips and pills: quick with a little give. */
  snappy: { type: 'spring', visualDuration: 0.22, bounce: 0.3 },
  /** Large surfaces (sheets, the document studio): no overshoot. */
  gentle: { type: 'spring', visualDuration: 0.5, bounce: 0.06 }
} satisfies Record<string, Transition>

/** Enter/exit for list items and messages. */
export const rise = {
  initial: { opacity: 0, y: 8, filter: 'blur(4px)' },
  animate: { opacity: 1, y: 0, filter: 'blur(0px)' },
  exit: { opacity: 0, y: -4, filter: 'blur(2px)' }
}

/** Press feedback for clickable surfaces. */
export const press = { whileTap: { scale: 0.96 }, transition: spring.snappy }
