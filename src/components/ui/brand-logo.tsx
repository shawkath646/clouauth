import Image from "next/image";

export const BRAND_ICON_DARK_URL =
  "https://assets.clouburstlab.com/branding/icon_dark.png";
export const BRAND_ICON_LIGHT_URL =
  "https://assets.clouburstlab.com/branding/icon_light.png";

export interface BrandLogoProps {
  className?: string;
  width?: number;
  height?: number;
  priority?: boolean;
  inline?: boolean;
}

export function BrandLogo({
  className = "h-5 w-auto object-contain",
  width = 112,
  height = 24,
  priority = false,
  inline = false,
}: BrandLogoProps) {
  const darkVisibility = inline ? "hidden dark:inline-block" : "hidden dark:block";
  const lightVisibility = inline ? "inline-block dark:hidden" : "block dark:hidden";

  return (
    <>
      <Image
        src={BRAND_ICON_DARK_URL}
        alt="clouburstlab"
        width={width}
        height={height}
        priority={priority}
        className={`${darkVisibility} ${className}`}
      />
      <Image
        src={BRAND_ICON_LIGHT_URL}
        alt="clouburstlab"
        width={width}
        height={height}
        priority={priority}
        className={`${lightVisibility} ${className}`}
      />
    </>
  );
}
