import { Suspense } from "react";
import { DangerZoneSection } from "@/components/profile/danger-zone-section";
import { DangerZoneSkeleton } from "@/components/profile/profile-skeletons";
import { requireSudoPage } from "@/actions/auth/sudo";
import { Metadata } from "next";
import { resolveLocale, getDictionary } from "@/lib/i18n/server";

export const instant = false;

export const metadata: Metadata = {
  title: "Danger Zone - Account Settings",
};

async function DangerZoneContent({ lang }: { lang: string }) {
  const locale = resolveLocale(lang);
  const dict = await getDictionary("profile_security", locale);

  await requireSudoPage(`/${locale}/profile/danger`, locale);

  return (
    <DangerZoneSection
      locale={locale}
      dict={dict.dangerZone}
    />
  );
}

export default async function DangerZonePage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const { lang } = await params;
  return (
    <Suspense fallback={<DangerZoneSkeleton />}>
      <DangerZoneContent lang={lang} />
    </Suspense>
  );
}
