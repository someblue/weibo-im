"use client";

import { useState } from "react";
import { Slider } from "@base-ui/react/slider";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

interface SegmentedSliderProps {
  label: string;
  options: readonly { value: string; name: string }[];
  value: string | null;
  disabled?: boolean;
  onCommit(value: string): void;
}

/** Show a local preview while dragging. Only the released step goes to the caller. */
export function SegmentedSlider({ label, options, value, disabled, onCommit }: SegmentedSliderProps) {
  const [preview, setPreview] = useState<number | null>(null);
  const selected = options.findIndex(option => option.value === value);
  const active = preview ?? selected;
  if (!options.length) return null;
  // A slider always has a value. Do not imply the first step is selected when
  // the saved value disappeared: let the user explicitly choose any step.
  if (selected < 0) {
    return (
      <ToggleGroup aria-label={label} disabled={disabled} value={[]}
        onValueChange={next => { if (next.length) onCommit(next[0]); }}
        className="w-full gap-0 border border-border bg-background p-0.5">
        {options.map(option => (
          <ToggleGroupItem key={option.value} value={option.value} title={option.name}
            className="h-7 min-w-0 flex-1 px-1 text-xs">
            <span className="truncate">{option.name}</span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    );
  }
  if (options.length === 1) return null;

  return (
    <Slider.Root aria-label={label} disabled={disabled} min={0} max={options.length - 1}
      step={1} thumbAlignment="edge" value={active}
      onValueChange={setPreview}
      onPointerCancel={() => setPreview(null)}
      onValueCommitted={index => {
        setPreview(null);
        if (!disabled && index !== selected && options[index]) onCommit(options[index].value);
      }}
      className="min-w-0 rounded-lg border border-border bg-background p-0.5 focus-within:ring-2 focus-within:ring-ring/60 data-disabled:opacity-60">
      <Slider.Control data-slot="segmented-slider" className="relative flex h-7 w-full touch-none items-center select-none cursor-pointer">
        <Slider.Track className="relative flex size-full items-center">
          {options.map((option, index) => (
            <span key={option.value} title={option.name} aria-hidden
              data-current={index === active || undefined}
              className="flex h-full min-w-0 flex-1 items-center justify-center rounded-md px-1 text-muted-foreground hover:bg-muted data-current:bg-card data-current:font-semibold data-current:text-accent-foreground data-current:shadow-sm data-current:ring-1 data-current:ring-inset data-current:ring-primary/50">
              <span className="truncate">{option.name}</span>
            </span>
          ))}
          <Slider.Thumb aria-label={label} aria-valuetext={options[active]?.name ?? "请选择"}
            className="h-full cursor-grab rounded-md active:cursor-grabbing"
            style={{ width: `${100 / options.length}%` }} />
        </Slider.Track>
      </Slider.Control>
    </Slider.Root>
  );
}
