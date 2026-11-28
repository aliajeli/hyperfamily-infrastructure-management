# Design System

## Brand palette
- Brand Teal: #00A5B5; hover #008C99; soft #E5F6F7
- Brand Red: #C8191E
- Gray: #58595B
- Light background: #F8F9FA
- Border: #E0E0E0; White: #FFFFFF
- Dark Navy: #172B3A; dark surface #203746
- Success: #16A36A; Warning: #E9A23B; Critical: #C8191E; Info: #3685C5

## UI principles
Professional desktop-first responsive layout, restrained shadows, clear hierarchy, consistent spacing, accessible contrast, keyboard focus, reusable components, status labels with text and color, and explicit DEMO disclosures for simulated data.

## Phase 0 implementation
Lucide React icons, Recharts for charts, custom CSS tokens and reusable React components. The final production design system can migrate to Tailwind CSS and shadcn/ui without changing domain contracts.

## Motion
Use short transitions for direct manipulation (roughly 160–260 ms) and slightly longer entrance motion (roughly 400–500 ms). Prefer opacity and transform to avoid layout thrashing. Stagger related dashboard cards subtly. Always honor `prefers-reduced-motion: reduce`; animation must never be required to understand status or complete an action.
