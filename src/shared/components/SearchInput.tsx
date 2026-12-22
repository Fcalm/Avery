import { useId, useRef, type InputHTMLAttributes, type RefObject } from 'react';
import { Icon } from './Icon';

interface SearchInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'defaultValue' | 'onChange'> {
  type?: 'search' | 'text';
  value: string;
  onValueChange: (value: string) => void;
  inputRef?: RefObject<HTMLInputElement | null>;
  leadingIconSize?: number;
  clearable?: boolean;
}

export function SearchInput({ id, type = 'search', value, onValueChange, inputRef, leadingIconSize, clearable = true, ...props }: SearchInputProps) {
  const generatedId = useId();
  const localRef = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? localRef;
  const fieldId = id ?? generatedId;

  return <>
    {leadingIconSize && <label className="search-input-icon" htmlFor={fieldId} aria-hidden="true"><Icon name="search" size={leadingIconSize} /></label>}
    <input {...props} data-search-input id={fieldId} ref={ref} type={type} value={value} onChange={(event) => onValueChange(event.target.value)} />
    {clearable && value.length > 0 && !props.disabled && !props.readOnly && <button
      className="search-input-clear"
      type="button"
      aria-label="清空搜索"
      title="清空搜索"
      onClick={() => { onValueChange(''); ref.current?.focus(); }}
    ><Icon name="close" size={14} /></button>}
  </>;
}
