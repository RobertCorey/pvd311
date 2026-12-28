/** Providence in the footer: triple-deckers, the Superman Building, the bridge with WaterFire braziers, the State House
 *  and an armory tower, drawn in the screenprint style. Decorative only. */
export default function Skyline({ className }: { className?: string }) {
  return <img src="/art/skyline.svg" className={className} alt="" width={600} height={130} loading="lazy" decoding="async" />;
}
