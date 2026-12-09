import React from "react";
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  CircleStop,
  Clock,
  Code,
  Download,
  Ellipsis,
  Eye,
  FileText,
  FileType,
  Folder,
  Globe,
  House,
  Image,
  Info,
  LayoutGrid,
  Lock,
  MessageCircle,
  Mic,
  Monitor,
  Moon,
  PanelLeft,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Plug,
  Plus,
  Power,
  Presentation,
  Puzzle,
  RefreshCw,
  Search,
  Send,
  Server,
  Settings,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  Sun,
  Trash2,
  TriangleAlert,
  Upload,
  User,
  Video,
  Workflow,
  X,
  type LucideIcon,
} from "lucide-react";

export type IconName =
  | "plus"
  | "spark"
  | "skills"
  | "mcp"
  | "folder"
  | "automation"
  | "settings"
  | "file"
  | "presentation"
  | "pdf"
  | "trash"
  | "record"
  | "code"
  | "power"
  | "search"
  | "close"
  | "check"
  | "shield"
  | "plug"
  | "eye"
  | "network"
  | "mic"
  | "paperclip"
  | "more"
  | "panel"
  | "info"
  | "arrow"
  | "warning"
  | "clock"
  | "user"
  | "model"
  | "chevron"
  | "send"
  | "image"
  | "terminal"
  | "book"
  | "download"
  | "upload"
  | "edit"
  | "pause"
  | "stop"
  | "play"
  | "refresh"
  | "lock"
  | "grid"
  | "home"
  | "chat"
  | "sun"
  | "moon"
  | "monitor";

const ICONS: Record<IconName, LucideIcon> = {
  plus: Plus,
  spark: Sparkles,
  skills: Puzzle,
  mcp: Server,
  folder: Folder,
  automation: Workflow,
  settings: Settings,
  file: FileText,
  presentation: Presentation,
  pdf: FileType,
  trash: Trash2,
  record: Video,
  code: Code,
  power: Power,
  search: Search,
  close: X,
  check: Check,
  shield: ShieldCheck,
  plug: Plug,
  eye: Eye,
  network: Globe,
  mic: Mic,
  paperclip: Paperclip,
  more: Ellipsis,
  panel: PanelLeft,
  info: Info,
  arrow: ArrowRight,
  warning: TriangleAlert,
  clock: Clock,
  user: User,
  model: Sparkles,
  chevron: ChevronDown,
  send: Send,
  image: Image,
  terminal: SquareTerminal,
  book: BookOpen,
  download: Download,
  upload: Upload,
  edit: Pencil,
  pause: Pause,
  stop: CircleStop,
  play: Play,
  refresh: RefreshCw,
  lock: Lock,
  grid: LayoutGrid,
  home: House,
  chat: MessageCircle,
  sun: Sun,
  moon: Moon,
  monitor: Monitor,
};

export interface IconProps extends React.SVGProps<SVGSVGElement> {
  name: IconName;
  size?: number;
}

export default function Icon({ name, size = 20, ...rest }: IconProps) {
  const Glyph = ICONS[name];
  return (
    <Glyph
      size={size}
      strokeWidth={1.7}
      absoluteStrokeWidth
      aria-hidden="true"
      {...rest}
    />
  );
}
