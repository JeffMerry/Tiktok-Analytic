import { ClipLibrary } from "@/components/clip-library";
import { Sidebar } from "@/components/sidebar";

export default function VideosPage() {
  return <div className="flex min-h-svh bg-background">
    <Sidebar />
    <ClipLibrary />
  </div>;
}
