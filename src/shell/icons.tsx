import type { ReactNode } from "react";

const sf = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.65,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true as const,
};

/** iOS SF-Symbol style navigation icons: outlined when inactive, filled when active. */
export const NavLibraryIcon = ({ active }: { active?: boolean }): ReactNode =>
  active ? (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="3" y="4.2" width="4.6" height="16" rx="1.3" />
      <rect x="8.7" y="4.2" width="4.6" height="16" rx="1.3" />
      <path d="M14.95 5.95l2.7-.72a1.3 1.3 0 0 1 1.6.92l3.15 11.75a1.3 1.3 0 0 1-.92 1.6l-2.7.72a1.3 1.3 0 0 1-1.6-.92l-3.15-11.75a1.3 1.3 0 0 1 .92-1.6z" />
    </svg>
  ) : (
    <svg {...sf}>
      <rect x="3.2" y="4.4" width="4.4" height="15.6" rx="1.2" />
      <rect x="8.8" y="4.4" width="4.4" height="15.6" rx="1.2" />
      <path d="M15.1 6.1l2.6-.7a1.2 1.2 0 0 1 1.47.85l3.1 11.6a1.2 1.2 0 0 1-.85 1.47l-2.6.7a1.2 1.2 0 0 1-1.47-.85l-3.1-11.6A1.2 1.2 0 0 1 15.1 6.1z" />
    </svg>
  );

export const NavInboxIcon = ({ active }: { active?: boolean }): ReactNode =>
  active ? (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path fillRule="evenodd" d="M7.25 4.1h9.5a2.8 2.8 0 0 1 2.66 1.95L21.8 13.4v3.8a3 3 0 0 1-3 3H5.2a3 3 0 0 1-3-3v-3.8l2.39-7.35A2.8 2.8 0 0 1 7.25 4.1zm.1 1.7a1.1 1.1 0 0 0-1.05.77L4.3 12.8h4.2a.8.8 0 0 1 .71.43l.58 1.07h4.42l.58-1.07a.8.8 0 0 1 .71-.43h4.2l-2-6.23a1.1 1.1 0 0 0-1.05-.77z" />
    </svg>
  ) : (
    <svg {...sf}>
      <path d="M3 13.6l2.35-7.3A2 2 0 0 1 7.25 4.9h9.5a2 2 0 0 1 1.9 1.4L21 13.6v3.6a2.2 2.2 0 0 1-2.2 2.2H5.2A2.2 2.2 0 0 1 3 17.2z" />
      <path d="M3 13.6h5.1l1.2 2.2h5.4l1.2-2.2H21" />
    </svg>
  );

export const NavVaultIcon = ({ active }: { active?: boolean }): ReactNode =>
  active ? (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M7 2.8h10a2.4 2.4 0 0 1 2.4 2.4v15.4a.8.8 0 0 1-1.24.67L12 17.1l-6.16 4.17A.8.8 0 0 1 4.6 20.6V5.2A2.4 2.4 0 0 1 7 2.8z" />
    </svg>
  ) : (
    <svg {...sf}>
      <path d="M7 3.6h10a1.6 1.6 0 0 1 1.6 1.6v15.2L12 16.1l-6.6 4.3V5.2A1.6 1.6 0 0 1 7 3.6z" />
    </svg>
  );

/** Lucide-style settings gear, centered on the 24×24 viewBox. */
export const GearIcon = (): ReactNode => (
  <svg {...sf}>
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

export const GridIcon = (): ReactNode => (
  <svg {...sf}>
    <rect x="3.6" y="3.6" width="7" height="7" rx="2" />
    <rect x="13.4" y="3.6" width="7" height="7" rx="2" />
    <rect x="3.6" y="13.4" width="7" height="7" rx="2" />
    <rect x="13.4" y="13.4" width="7" height="7" rx="2" />
  </svg>
);

export const ListIcon = (): ReactNode => (
  <svg {...sf}>
    <path d="M8.6 6.2h11.6M8.6 12h11.6M8.6 17.8h11.6" />
    <circle cx="4.4" cy="6.2" r=".95" fill="currentColor" stroke="none" />
    <circle cx="4.4" cy="12" r=".95" fill="currentColor" stroke="none" />
    <circle cx="4.4" cy="17.8" r=".95" fill="currentColor" stroke="none" />
  </svg>
);

export const PlusIcon = ({ strokeWidth = 1.85 }: { strokeWidth?: number }): ReactNode => (
  <svg {...sf} strokeWidth={strokeWidth}>
    <path d="M12 5.2v13.6M5.2 12h13.6" />
  </svg>
);

export const EllipsisCircleIcon = (): ReactNode => (
  <svg {...sf}>
    <circle cx="12" cy="12" r="9.2" />
    <circle cx="7.6" cy="12" r="1.25" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.25" fill="currentColor" stroke="none" />
    <circle cx="16.4" cy="12" r="1.25" fill="currentColor" stroke="none" />
  </svg>
);

export const SpeechBubbleIcon = (): ReactNode => (
  <svg {...sf}>
    <path d="M12 4.2c-5.1 0-9.2 3.35-9.2 7.5 0 2.2 1.15 4.15 3 5.5-.1 1.2-.65 2.3-1.55 3.15 1.75-.1 3.3-.75 4.45-1.75.98.3 2.1.5 3.3.5 5.1 0 9.2-3.35 9.2-7.4S17.1 4.2 12 4.2z" />
  </svg>
);

export const CameraIcon = (): ReactNode => (
  <svg {...sf}>
    <path d="M5.2 7.2h2.1c.5 0 .9-.25 1.15-.7l.55-1.05c.25-.45.7-.7 1.2-.7h3.6c.5 0 .95.25 1.2.7l.55 1.05c.25.45.65.7 1.15.7h2.1a2.6 2.6 0 0 1 2.6 2.6v7.6a2.6 2.6 0 0 1-2.6 2.6H5.2a2.6 2.6 0 0 1-2.6-2.6V9.8a2.6 2.6 0 0 1 2.6-2.6z" />
    <circle cx="12" cy="13.4" r="3.5" />
  </svg>
);

export const OpenBookIcon = (): ReactNode => (
  <svg {...sf}>
    <path d="M12 6.9C10.3 5.5 7.9 4.8 3.4 4.8v12.9c4.5 0 6.9.7 8.6 2.1 1.7-1.4 4.1-2.1 8.6-2.1V4.8c-4.5 0-6.9.7-8.6 2.1z" />
    <path d="M12 6.9v12.9" />
  </svg>
);

export const PlayCircleIcon = (): ReactNode => (
  <svg {...sf}>
    <circle cx="12" cy="12" r="9.2" />
    <path d="M10.1 8.8l5.6 3.2-5.6 3.2z" fill="currentColor" stroke="none" />
  </svg>
);

export const ArchiveBoxIcon = (): ReactNode => (
  <svg {...sf}>
    <rect x="2.4" y="3.8" width="19.2" height="4.4" rx="1.4" />
    <path d="M4.1 8.2v9.6a2.4 2.4 0 0 0 2.4 2.4h11a2.4 2.4 0 0 0 2.4-2.4V8.2" />
    <path d="M9.7 11.9h4.6" strokeWidth={1.8} />
  </svg>
);

export const PencilIcon = (): ReactNode => (
  <svg {...sf}>
    <path d="M4.2 19.8l1.05-3.9L15.9 5.25a1.9 1.9 0 0 1 2.7 0l.15.15a1.9 1.9 0 0 1 0 2.7L8.1 18.75z" />
    <path d="M14.2 6.95l2.85 2.85" />
    <path d="M5.25 15.9l2.85 2.85" strokeWidth={1.2} />
  </svg>
);

export const BackChevronIcon = (): ReactNode => (
  <svg viewBox="0 0 12 20" fill="none" stroke="currentColor" strokeWidth={2.1} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9.5 2.5L2.5 10l7 7.5" />
  </svg>
);

export const EmptyBookIcon = (): ReactNode => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.15} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 6.6C10.2 5.2 7.8 4.6 4 4.6v13.2c3.8 0 6.2.6 8 2 1.8-1.4 4.2-2 8-2V4.6c-3.8 0-6.2.6-8 2z" />
    <path d="M12 6.6v13.2" />
    <path d="M15.6 4.9v6.2l1.7-1.4 1.7 1.4V4.7" />
  </svg>
);
