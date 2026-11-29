import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-ghost';

/** Text button. Variants map to `.btn.primary` etc. so plain markup and this component look identical. */
export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg'; icon?: IconName; block?: boolean; children?: ReactNode }
>(function Button({ variant = 'secondary', size = 'md', icon, block, className = '', children, type = 'button', ...rest }, ref) {
  return (
    <button ref={ref} type={type} className={`btn ${variant === 'secondary' ? '' : variant} ${size === 'md' ? '' : size} ${block ? 'block' : ''} ${className}`} {...rest}>
      {icon && <Icon name={icon} size={size === 'sm' ? 14 : 16} />}
      {children}
    </button>
  );
});

/** Square icon-only button with an accessible name that doubles as its tooltip. */
export const IconButton = forwardRef<
  HTMLButtonElement,
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { label: string; icon: IconName | ReactNode; size?: 'sm' | 'md' | 'lg'; iconSize?: number; tooltip?: boolean; pressed?: boolean }
>(function IconButton({ label, icon, size = 'md', iconSize, tooltip = true, pressed, className = '', type = 'button', ...rest }, ref) {
  const px = iconSize ?? (size === 'sm' ? 16 : size === 'lg' ? 20 : 18);
  return (
    <button
      ref={ref}
      type={type}
      className={`icon-btn ${size === 'md' ? '' : size} ${className}`}
      aria-label={label}
      aria-pressed={pressed}
      data-tooltip={tooltip ? label : undefined}
      {...rest}
    >
      {typeof icon === 'string' ? <Icon name={icon as IconName} size={px} /> : icon}
    </button>
  );
});
