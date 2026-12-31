import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

export interface Item<T extends string> { value: T; label: string; off?: boolean }

export function Choice<T extends string>({ id, label, value, items, note, busy, disabled, onChange }: { id: string; label: string; value: T; items: Array<Item<T>>; note?: string; /** What the note says is being done. */ busy?: boolean; disabled?: boolean; onChange: (v: T) => void }) {
    return (
        <Field>
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            <Select items={items} value={value} disabled={disabled} onValueChange={(v) => v !== null && onChange(v as T)}>
                <SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent><SelectGroup>{items.map((i) => <SelectItem key={i.value} value={i.value} disabled={i.off}>{i.label}</SelectItem>)}</SelectGroup></SelectContent>
            </Select>
            {note && <FieldDescription className={cn(busy && "flex items-center gap-2")}>{busy && <Spinner />}{note}</FieldDescription>}
        </Field>
    );
}

/** One of a few, each with a word beside it. */
export function Radios<T extends string>({ label, value, items, onChange }: { label: string; value: T; items: Array<{ value: T; label: string; note?: string; off?: boolean }>; onChange: (v: T) => void }) {
    return (
        <div role="radiogroup" aria-label={label} className="flex flex-col gap-2">
            {items.map((i) => {
                const on: boolean = i.value === value;
                return (
                    <button key={i.value} type="button" role="radio" aria-checked={on} disabled={i.off} onClick={() => onChange(i.value)} className="flex items-center gap-3 rounded-md border p-3 text-left text-sm transition-colors outline-none hover:bg-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60 aria-checked:border-primary aria-checked:bg-primary/8">
                        <span className={cn("flex size-4.5 shrink-0 items-center justify-center rounded-full border border-muted-foreground/60", on && "border-primary bg-primary")}>{on && <span className="size-1.5 rounded-full bg-primary-foreground" />}</span>
                        <span className="flex-1 font-medium">{i.label}</span>
                        {i.note && <span className="text-right text-[0.8rem] text-muted-foreground">{i.note}</span>}
                    </button>
                );
            })}
        </div>
    );
}
