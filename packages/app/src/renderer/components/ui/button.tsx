import { cva, type VariantProps } from 'class-variance-authority';
import type { ButtonHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

const button = cva('inline-flex shrink-0 items-center whitespace-nowrap justify-center gap-2 rounded-lg text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50 disabled:pointer-events-none', {
  variants: {
    variant: {
      primary: 'bg-primary text-primary-foreground hover:bg-primary/90',
      ghost: 'text-muted-foreground hover:bg-accent hover:text-foreground',
      outline: 'border border-border hover:bg-accent',
    },
    size: { sm: 'h-8 px-3', md: 'h-9 px-4' },
  },
  defaultVariants: { variant: 'outline', size: 'md' },
});

export function Button({ className, variant, size, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof button>) {
  return <button className={cn(button({ variant, size }), className)} {...p} />;
}
