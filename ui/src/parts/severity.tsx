import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export const Severity = ({ w, name }: { w: number; name: string }) => <Badge className={cn(w === 0 ? "bg-serious text-white" : w === 1 ? "bg-medium text-black" : "bg-white/12 text-foreground")}>{name}</Badge>;
