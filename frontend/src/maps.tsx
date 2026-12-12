import { Icon } from "./brand";

/*
 * Directions in Google Maps (Maps URLs API, no key: https://developers.google.com/maps/documentation/urls).
 * Used by hospital lab and pharmacy staff to reach a patient's home for sample collection or delivery.
 */
export interface Place { lat?: number | string | null; lng?: number | string | null; name?: string; address?: string }

const coordsOf = (p: Place): [number, number] | null => {
  const lat = Number(p.lat), lng = Number(p.lng);
  return p.lat != null && p.lng != null && Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
};
const labelOf = (p: Place) => [p.name, p.address].filter(Boolean).join(", ");

export const directionsUrl = (p: Place) => {
  const c = coordsOf(p);
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(c ? `${c[0]},${c[1]}` : labelOf(p))}`;
};

export const DirectionsLink = ({ place, label = "Directions", className = "sm" }: { place: Place; label?: string; className?: string }) => (
  <a href={directionsUrl(place)} target="_blank" rel="noreferrer" className={`btnlink ${className}`}><Icon n="pin" />{label}</a>
);
