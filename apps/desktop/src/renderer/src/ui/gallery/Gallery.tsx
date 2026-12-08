import { GalleryPanel } from "./GalleryPanel";
import styles from "./Gallery.module.css";

/** Every primitive in both themes, side by side. Open the web preview with ?gallery. */
export function Gallery() {
  return (
    <div className={styles.page}>
      <GalleryPanel theme="dark" title="深色" />
      <GalleryPanel theme="light" title="浅色" />
    </div>
  );
}
