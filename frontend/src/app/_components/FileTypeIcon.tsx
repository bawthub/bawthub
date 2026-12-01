import consoleIcon from "@/assets/file-icons/console.svg?no-inline";
import cssIcon from "@/assets/file-icons/css.svg?no-inline";
import databaseIcon from "@/assets/file-icons/database.svg?no-inline";
import fileIcon from "@/assets/file-icons/file.svg?no-inline";
import fontIcon from "@/assets/file-icons/font.svg?no-inline";
import htmlIcon from "@/assets/file-icons/html.svg?no-inline";
import imageIcon from "@/assets/file-icons/image.svg?no-inline";
import jsonIcon from "@/assets/file-icons/json.svg?no-inline";
import licenseIcon from "@/assets/file-icons/license.svg?no-inline";
import lockIcon from "@/assets/file-icons/lock.svg?no-inline";
import makefileIcon from "@/assets/file-icons/makefile.svg?no-inline";
import markdownIcon from "@/assets/file-icons/markdown.svg?no-inline";
import tomlIcon from "@/assets/file-icons/toml.svg?no-inline";
import xmlIcon from "@/assets/file-icons/xml.svg?no-inline";
import yamlIcon from "@/assets/file-icons/yaml.svg?no-inline";
import { resolveFileTypeIcon, type FileTypeIconName } from "@/lib/fileTypeIcon";

// File types stay distinct in the resolver; the public profile uses neutral artwork.
const ICON_URLS: Record<FileTypeIconName, string> = {
  console: consoleIcon,
  css: cssIcon,
  database: databaseIcon,
  docker: fileIcon,
  file: fileIcon,
  font: fontIcon,
  html: htmlIcon,
  image: imageIcon,
  javascript: consoleIcon,
  json: jsonIcon,
  license: licenseIcon,
  lock: lockIcon,
  makefile: makefileIcon,
  markdown: markdownIcon,
  npm: jsonIcon,
  pdf: fileIcon,
  prisma: databaseIcon,
  python: consoleIcon,
  react: consoleIcon,
  "react-ts": consoleIcon,
  toml: tomlIcon,
  typescript: consoleIcon,
  vite: fileIcon,
  xml: xmlIcon,
  yaml: yamlIcon,
};

export default function FileTypeIcon({
  path,
  className = "h-4 w-4",
}: {
  path: string;
  className?: string;
}) {
  return (
    <img
      src={ICON_URLS[resolveFileTypeIcon(path)]}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={`shrink-0 object-contain ${className}`}
    />
  );
}
