import { ReadingHandoff } from "@/components/flow/reading-handoff";
import { SupportChat } from "@/components/support/support-chat";

export default function SiteLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <div className="preview-theme flex flex-1 flex-col bg-bg text-ink">
      <ReadingHandoff>{children}</ReadingHandoff>
      <SupportChat />
    </div>
  );
}
