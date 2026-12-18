# Design

OrgSaathi has its own visual identity. Layout patterns follow common
desktop conventions; colours, logo, icons, and copy are original.

## Colours

| Role | Value | Use |
|---|---|---|
| Primary | `#0F766E` deep teal | Primary actions, active states |
| Highlight | `#B45309` amber | Attention, warnings accents |
| Sidebar | `#0B2E2A` dark teal | Icon rail background |
| Surface | `#F4F7F7` | Panels and cards |
| Text | `#14201E` | Primary text |
| Text muted | `#52635F` | Secondary text |
| Success | `#067647` | Passed steps |
| Danger | `#B42318` | Failed steps, destructive actions |

All text/background pairs pass WCAG AA contrast (verified 12/12 pairs).

## Typography and spacing

- Typeface: Inter, with Segoe UI fallback on Windows.
- Type scale: 12 / 13 / 14 / 16 / 20 / 28.
- Spacing: 4-point scale (4, 8, 12, 16, 24, 32, 48, 64).
- Corner radius: 6 / 8 / 12, pill for badges and toggles.

## Layout

Studio is three panes: a 56px icon rail plus 280px test tree, the step
editor in the centre, and a 340px step checklist on the right. A 48px
header carries project and environment context; a status bar shows the
active environment, branch, and problem count.

## Signature patterns

- **Step checklist:** plain-English indented tree. Parent rows are
  screen contexts ("On Lead New screen"); child rows are actions
  ("Set the Lead Status field to New"). Green check means passed,
  hollow circle means pending. Hover reveals drag, edit, duplicate,
  and delete; insertion lines offer "+ Add Step".
- **Draft step form:** collapsible cards — Page Structure, Field
  Details, Interaction Type, Waits, Options — with Cancel and a primary
  Add & Do action.
- **Transport bar:** previous step, play/pause, next step, stop, for
  interactive building and debugging.
- **Readable failures:** a failed step explains itself in plain
  language next to its screenshot. No raw stack traces by default.

## Logo

A checkmark merged with a play symbol, recognisable from 16px favicon
to 1024px app icon. The name and logo are project trademarks; forks
must rebrand.
