import { useId, type CSSProperties } from "react";

export type CharacterActionId = "reading" | "typing" | "inspecting" | "coffee";
export const CHARACTER_ACTIONS = [
  { id: "reading", label: "Reading", description: "Looking through references." },
  { id: "typing", label: "Typing", description: "Writing the next little breakthrough." },
  { id: "inspecting", label: "Inspecting", description: "Keeping an eye on delegated work." },
  { id: "coffee", label: "Coffee break", description: "Taking a quiet coffee break." },
] as const;

export function AgentCharacterActionOverlay({ action, paletteId = "bubblegum-sky", size = 112 }: { action?: CharacterActionId | null; paletteId?: string; size?: number }) {
  const gradient = useId();
  if (!action) return null;
  const paw = `url(#${gradient})`;
  return <svg data-character-action={action} data-action-size={size} aria-hidden viewBox="0 0 112 112"
    className="pet-action pointer-events-none absolute inset-0 size-full overflow-visible"
    style={{ "--pet-paw-a": `var(--agent-cap-v1-${paletteId}-a)`, "--pet-paw-b": `var(--agent-cap-v1-${paletteId}-b)` } as CSSProperties}
    fill="var(--card)" stroke="var(--foreground)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <defs><linearGradient id={gradient} x2="0" y2="1"><stop stopColor="var(--pet-paw-a)" /><stop offset="1" stopColor="var(--pet-paw-b)" /></linearGradient></defs>
    {action === "reading" && <g>
      <path d="M56 79 Q41 70 23 77 L25 100 Q42 96 56 105 Q70 96 87 100 L89 77 Q71 70 56 79Z" />
      <path d="M56 79V105 M30 82Q41 79 50 84 M30 88Q41 85 50 90 M62 84Q73 79 82 82 M62 90Q73 85 82 88" fill="none" stroke="var(--border)" />
      <path className="pet-page" d="M56 79 Q70 72 84 76 L82 98 Q68 96 56 105Z" />
      <ellipse cx="25" cy="90" rx="6" ry="8" fill={paw} /><ellipse cx="87" cy="90" rx="6" ry="8" fill={paw} />
    </g>}
    {action === "typing" && <g>
      <path d="M26 83H86L95 103Q56 110 17 103Z" fill="var(--foreground)" />
      <g className="pet-keys" fill="var(--studio-accent)" stroke="none">{[35,46,57,68,79].map(x => <g key={x}><circle cx={x} cy="91" r="1.6" /><circle cx={x-3} cy="97" r="1.6" /></g>)}</g>
      <path d="M42 102H70" stroke="var(--muted-foreground)" />
      <ellipse className="pet-paw-left" cx="37" cy="84" rx="8" ry="6" fill={paw} /><ellipse className="pet-paw-right" cx="75" cy="84" rx="8" ry="6" fill={paw} />
      <path className="pet-cursor" d="M83 65V73 M80 65H86 M80 73H86" fill="none" stroke="var(--studio-accent)" />
    </g>}
    {action === "inspecting" && <g className="pet-magnifier">
      <path d="M77 86L91 104" stroke="var(--foreground)" strokeWidth="6" />
      <circle cx="68" cy="75" r="17" fill="var(--surface-elevated)" fillOpacity="0.45" stroke="var(--studio-accent)" strokeWidth="4" />
      <path d="M59 73Q59 65 67 65 M65 85L78 72" stroke="var(--card)" fill="none" />
      <ellipse cx="85" cy="96" rx="7" ry="6" fill={paw} />
    </g>}
    {action === "coffee" && <g>
      <g fill="none" stroke="var(--muted-foreground)"><path className="pet-steam" d="M66 76C57 69 73 66 65 59" /><path className="pet-steam pet-steam-second" d="M77 75C69 68 84 64 77 57" /></g>
      <g className="pet-mug"><path d="M86 84C103 80 103 101 86 98" fill="none" strokeWidth="3" /><path d="M57 82H88L85 102Q73 109 60 102Z" /><ellipse cx="72.5" cy="82" rx="15.5" ry="4" fill="var(--muted-foreground)" /><path d="M67 94Q73 99 79 93" fill="none" stroke="var(--studio-accent)" /><ellipse cx="57" cy="94" rx="6" ry="7" fill={paw} /><ellipse cx="88" cy="97" rx="6" ry="7" fill={paw} /></g>
    </g>}
  </svg>;
}
