// AI Elements "Suggestion" pattern (https://ui.shadcn.com/docs/ai-elements/base/suggestion):
// short prompts you can send in one click, in a row that scrolls sideways with faded edges.
import { motion } from 'motion/react'
import { spring } from '@/lib/motion'

export function Suggestions({ items, onPick }: { items: string[]; onPick: (prompt: string) => void }): React.JSX.Element {
  return (
    <div className="no-scrollbar scroll-fade-x flex gap-2 overflow-x-auto overscroll-x-contain py-1" role="list" aria-label="Suggestions">
      {items.map((item, i) => (
        <motion.button key={item} type="button" role="listitem" onClick={() => onPick(item)}
          initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ ...spring.smooth, delay: 0.03 * i }}
          whileHover={{ y: -1 }} whileTap={{ scale: 0.97 }}
          className="h-8 shrink-0 cursor-pointer rounded-full border border-[#E4E4E7] bg-white px-3.5 text-xs text-[#3F3F46] shadow-xs hover:bg-[#F4F4F5] dark:border-[#27272A] dark:bg-card dark:text-secondary-foreground dark:hover:bg-muted">
          {item}
        </motion.button>
      ))}
    </div>
  )
}
