'use client'

import { ChevronsUpDownIcon } from 'lucide-react'
import type { ComponentProps } from 'react'
import { createContext, useContext } from 'react'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle
} from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'

interface PlanContextValue {
  isStreaming: boolean
}

const PlanContext = createContext<PlanContextValue | null>(null)

const usePlan = (): PlanContextValue => {
  const context = useContext(PlanContext)
  if (!context) {
    throw new Error('Plan components must be used within Plan')
  }
  return context
}

export type PlanProps = ComponentProps<typeof Collapsible> & {
  isStreaming?: boolean
}

export const Plan = ({ className, isStreaming = false, children, ...props }: PlanProps) => (
  <PlanContext.Provider value={{ isStreaming }}>
    <Collapsible data-slot="plan" {...props}>
      <Card
        className={cn(
          'rounded-2xl border border-black/[0.08] bg-white shadow-[0_4px_24px_rgba(0,0,0,0.04)] dark:border-white/[0.09] dark:bg-card',
          className
        )}
      >
        {children}
      </Card>
    </Collapsible>
  </PlanContext.Provider>
)

export type PlanHeaderProps = ComponentProps<typeof CardHeader>

export const PlanHeader = ({ className, ...props }: PlanHeaderProps) => (
  <CardHeader
    className={cn('flex items-start justify-between', className)}
    data-slot="plan-header"
    {...props}
  />
)

export type PlanTitleProps = Omit<ComponentProps<typeof CardTitle>, 'children'> & {
  children: string
}

export const PlanTitle = ({ children, className, ...props }: PlanTitleProps) => {
  const { isStreaming } = usePlan()

  return (
    <CardTitle
      className={cn(isStreaming && 'shimmer-text', className)}
      data-slot="plan-title"
      {...props}
    >
      {children}
    </CardTitle>
  )
}

export type PlanDescriptionProps = Omit<ComponentProps<typeof CardDescription>, 'children'> & {
  children: string
}

export const PlanDescription = ({ className, children, ...props }: PlanDescriptionProps) => {
  const { isStreaming } = usePlan()

  return (
    <CardDescription
      className={cn(isStreaming && 'shimmer-text', className)}
      data-slot="plan-description"
      {...props}
    >
      {children}
    </CardDescription>
  )
}

export type PlanActionProps = ComponentProps<typeof CardAction>

export const PlanAction = (props: PlanActionProps) => (
  <CardAction data-slot="plan-action" {...props} />
)

export type PlanContentProps = ComponentProps<typeof CardContent>

export const PlanContent = (props: PlanContentProps) => (
  <CollapsibleContent>
    <CardContent data-slot="plan-content" {...props} />
  </CollapsibleContent>
)

export type PlanFooterProps = ComponentProps<'div'>

export const PlanFooter = ({ className, ...props }: PlanFooterProps) => (
  <CardFooter
    data-slot="plan-footer"
    className={cn('pt-3', className)}
    {...props}
  />
)

export type PlanTriggerProps = ComponentProps<typeof CollapsibleTrigger>

export const PlanTrigger = ({ className, ...props }: PlanTriggerProps) => (
  <CollapsibleTrigger
    className={cn(
      'flex size-7 items-center justify-center rounded-md text-[#71717A] dark:text-muted-foreground transition-colors hover:bg-[#F4F4F5] dark:hover:bg-muted hover:text-[#27272A] dark:hover:text-foreground cursor-pointer',
      className
    )}
    data-slot="plan-trigger"
    {...props}
  >
    <ChevronsUpDownIcon className="size-3.5" />
    <span className="sr-only">Toggle plan</span>
  </CollapsibleTrigger>
)
