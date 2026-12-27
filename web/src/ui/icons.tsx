import type { ReactNode, SVGProps } from "react";

// Line icons drawn on a 24 px grid, coloured by the surrounding text.

function Icon({ children, ...props }: SVGProps<SVGSVGElement> & { children: ReactNode }) {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

type P = SVGProps<SVGSVGElement>;

export const SearchIcon = (p: P) => (
  <Icon {...p}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m16 16 4.5 4.5" />
  </Icon>
);
export const BackIcon = (p: P) => (
  <Icon {...p}>
    <path d="m14.5 5-7 7 7 7" />
  </Icon>
);
export const CloseIcon = (p: P) => (
  <Icon {...p}>
    <path d="m6 6 12 12M18 6 6 18" />
  </Icon>
);
export const ListIcon = (p: P) => (
  <Icon {...p}>
    <path d="M9 6h11M9 12h11M9 18h11" />
    <path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01" strokeWidth="2.6" />
  </Icon>
);
export const GridIcon = (p: P) => (
  <Icon {...p}>
    <rect x="4.5" y="4.5" width="6" height="6" rx="1.5" />
    <rect x="13.5" y="4.5" width="6" height="6" rx="1.5" />
    <rect x="4.5" y="13.5" width="6" height="6" rx="1.5" />
    <rect x="13.5" y="13.5" width="6" height="6" rx="1.5" />
  </Icon>
);
export const BesideIcon = (p: P) => (
  <Icon {...p}>
    <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
    <path d="M9.5 5v14" />
    <path d="M6 8.8h1M6 12h1" />
  </Icon>
);
export const TextIcon = (p: P) => (
  <Icon {...p}>
    <path d="m3 18 4.5-11h1L13 18M4.6 14.5h6.8" />
    <path d="m14 18 3-7.5h.8l3 7.5M15.1 15.6h4.6" />
  </Icon>
);
/** Bars: the reading stats button. */
export const ChartIcon = (p: P) => (
  <Icon {...p}>
    <path d="M5 20v-7M12 20V5M19 20v-10" />
  </Icon>
);
/** Sliders: the settings button. */
export const GearIcon = (p: P) => (
  <Icon {...p}>
    <path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1" />
    <circle cx="15" cy="7" r="2" />
    <circle cx="9" cy="12" r="2" />
    <circle cx="17" cy="17" r="2" />
  </Icon>
);
export const PlayIcon = (p: P) => (
  <Icon fill="currentColor" stroke="none" {...p}>
    <path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l11-6.8a.8.8 0 0 0 0-1.4l-11-6.8a.8.8 0 0 0-1.2.7z" />
  </Icon>
);
export const PauseIcon = (p: P) => (
  <Icon fill="currentColor" stroke="none" {...p}>
    <rect x="6" y="5" width="4.2" height="14" rx="1.2" />
    <rect x="13.8" y="5" width="4.2" height="14" rx="1.2" />
  </Icon>
);
export const PreviousIcon = (p: P) => (
  <Icon fill="currentColor" stroke="none" {...p}>
    <path d="M19 6.3v11.4a.7.7 0 0 1-1.1.6L9.5 12.6a.7.7 0 0 1 0-1.2l8.4-5.7a.7.7 0 0 1 1.1.6z" />
    <rect x="5" y="5.5" width="2.4" height="13" rx="1" />
  </Icon>
);
export const NextIcon = (p: P) => (
  <Icon fill="currentColor" stroke="none" {...p}>
    <path d="M5 6.3v11.4a.7.7 0 0 0 1.1.6l8.4-5.7a.7.7 0 0 0 0-1.2L6.1 5.700a.7.7 0 0 0-1.1.6z" />
    <rect x="16.6" y="5.5" width="2.4" height="13" rx="1" />
  </Icon>
);
export const SkipIcon = ({ seconds, back, ...p }: P & { seconds: number; back?: boolean }) => (
  <Icon width="30" height="30" {...p}>
    <g transform={back ? undefined : "matrix(-1 0 0 1 24 0)"}>
      <path d="M4.5 12a7.5 7.5 0 1 0 2.6-5.7" />
      <path d="M4 4.500v3.200h3.2" />
    </g>
    <text
      x="12"
      y="15"
      textAnchor="middle"
      fontSize="7"
      fontWeight="700"
      fill="currentColor"
      stroke="none"
      fontFamily="system-ui, sans-serif"
    >
      {seconds}
    </text>
  </Icon>
);
export const HeadphonesIcon = (p: P) => (
  <Icon {...p}>
    <path d="M4.5 15v-3a7.5 7.5 0 0 1 15 0v3" />
    <rect x="3.5" y="14" width="4" height="6" rx="1.6" />
    <rect x="16.5" y="14" width="4" height="6" rx="1.6" />
  </Icon>
);
/** Somebody: "Who's this?". */
export const PersonIcon = (p: P) => (
  <Icon {...p}>
    <circle cx="12" cy="8" r="3.8" />
    <path d="M4.8 20c.6-4 3.500-6 7.200-6s6.600 2 7.200 6" />
  </Icon>
);
/** The people in the book, and all that is known so far. */
export const PeopleIcon = (p: P) => (
  <Icon {...p}>
    <circle cx="9" cy="8.500" r="3.300" />
    <path d="M2.800 19.500c.5-3.500 3-5.300 6.200-5.300s5.700 1.800 6.200 5.300M15.500 5.500a3.200 3.200 0 0 1 0 6.200M17.300 14.600c2.200.6 3.500 2.300 3.900 4.900" />
  </Icon>
);
export const BookIcon = (p: P) => (
  <Icon {...p}>
    <path d="M12 7c-2-1.5-4.5-2-8-2v13c3.5 0 6 .5 8 2 2-1.5 4.5-2 8-2V5c-3.5 0-6 .5-8 2zM12 7v13" />
  </Icon>
);
/** Lines of text with an arrow going back over them. */
export const RewindTextIcon = (p: P) => (
  <Icon {...p}>
    <path d="M4 6h16M12 12h8M12 18h8" />
    <path d="M8 11.500 4.500 15 8 18.500M4.500 15H9" />
  </Icon>
);
export const MoonIcon = (p: P) => (
  <Icon {...p}>
    <path d="M19.5 14.500A8 8 0 0 1 9.5 4.500a8 8 0 1 0 10 10z" />
  </Icon>
);
export const CheckIcon = (p: P) => (
  <Icon {...p}>
    <path d="m5 12.5 4.5 4.500L19 7.5" />
  </Icon>
);
export const MinusIcon = (p: P) => (
  <Icon {...p}>
    <path d="M6 12h12" />
  </Icon>
);
export const PlusIcon = (p: P) => (
  <Icon {...p}>
    <path d="M6 12h12M12 6v12" />
  </Icon>
);
export const SpeakerIcon = (p: P) => (
  <Icon {...p}>
    <path d="M4 9.500v5h3.500l4.5 4v-13l-4.5 4H4z" />
    <path d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11" />
  </Icon>
);
export const ChevronDownIcon = (p: P) => (
  <Icon {...p}>
    <path d="m6 9.5 6 6 6-6" />
  </Icon>
);
export const BookmarkIcon = ({ filled, ...p }: P & { filled?: boolean }) => (
  <Icon {...p} fill={filled ? "currentColor" : "none"}>
    <path d="M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1z" />
  </Icon>
);
export const NoteIcon = (p: P) => (
  <Icon {...p}>
    <path d="M5 5h14v10l-4 4H5z" />
    <path d="M15 19v-4h4M8.5 9.5h7M8.5 13h4" />
  </Icon>
);
export const CopyIcon = (p: P) => (
  <Icon {...p}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" />
  </Icon>
);
/** A selection carried over the page: a line that runs on past the edge of the sheet. */
export const OverleafIcon = (p: P) => (
  <Icon {...p}>
    <path d="M13 4.5H6a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h7M8 9h5M8 12.5h12M16.5 9l3.5 3.5-3.5 3.5" />
  </Icon>
);
export const QuoteCardIcon = (p: P) => (
  <Icon {...p}>
    <rect x="4.5" y="3.5" width="15" height="17" rx="3" />
    <path d="M8.5 11.5v-1a2 2 0 0 1 1.5-2M13.5 11.5v-1a2 2 0 0 1 1.5-2M8.5 11.5h1.6M13.5 11.5h1.6M8.5 16.5h7" />
  </Icon>
);
export const TrashIcon = (p: P) => (
  <Icon {...p}>
    <path d="M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7M10.5 11v5M13.5 11v5" />
  </Icon>
);
export const DownloadIcon = (p: P) => (
  <Icon {...p}>
    <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14" />
  </Icon>
);
export const DownloadedIcon = (p: P) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5v8M8.8 12.5 12 15.7l3.2-3.2" />
  </Icon>
);
/** A pencil: give something a name. */
export const PencilIcon = (p: P) => (
  <Icon {...p}>
    <path d="m4.5 19.5 1-4L16 5l3 3L8.5 18.5zM13.5 7.5l3 3" />
  </Icon>
);
/** Books on a shelf: the library. */
export const ShelfIcon = (p: P) => (
  <Icon {...p}>
    <path d="M5 4.5h3.5v15H5zM8.5 7.5H12v12H8.5zM13.6 6.2l3.3-.9 3.6 13.3-3.3.9z" />
  </Icon>
);
