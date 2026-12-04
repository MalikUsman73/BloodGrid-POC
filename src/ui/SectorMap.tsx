import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'react';
import { SECTORS } from '../data/sectors';

interface Props {
  requestSector: string;
  /** Number of selected donors in each sector. */
  picked: Record<string, number>;
  radiusKm: number;
}

/**
 * A real street map (OpenStreetMap) of the pilot area. Only sector centres are drawn: the request's sector, a ring for
 * the search radius, and a circle per sector sized by how many donors were picked there. A donor's own position is
 * never collected, so none can be shown.
 */
export function SectorMap({ requestSector, picked, radiusKm }: Props) {
  const el = useRef<HTMLDivElement>(null);
  // The page may pass a new object each render; only redraw when the counts really change.
  const pickedKey = JSON.stringify(picked);

  useEffect(() => {
    if (!el.current) return;
    const map = L.map(el.current, { zoomControl: true, attributionControl: true, scrollWheelZoom: false });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 17,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);

    const req = SECTORS.find((s) => s.id === requestSector);
    const points: L.LatLngExpression[] = [];
    for (const s of SECTORS) {
      const n = (JSON.parse(pickedKey) as Record<string, number>)[s.id] ?? 0;
      const at: L.LatLngExpression = [s.lat, s.lng];
      points.push(at);
      L.circleMarker(at, { radius: 3, color: '#64748b', weight: 1, fillOpacity: 0.8 })
        .bindTooltip(s.id, { permanent: true, direction: 'right', offset: [6, 0], className: 'sector-label' })
        .addTo(map);
      if (n > 0) {
        L.circleMarker(at, { radius: 6 + n * 2.5, color: '#b91c1c', weight: 1, fillColor: '#dc2626', fillOpacity: 0.75 })
          .bindTooltip(`${s.id}: ${n} donor${n === 1 ? '' : 's'} picked`)
          .addTo(map);
      }
    }
    if (req) {
      L.circle([req.lat, req.lng], { radius: radiusKm * 1000, color: '#0f172a', weight: 1.5, dashArray: '5 5', fillOpacity: 0.04 }).addTo(map);
      L.circleMarker([req.lat, req.lng], { radius: 11, color: '#0f172a', weight: 2.5, fillOpacity: 0 })
        .bindTooltip(`Request in ${req.id}`)
        .addTo(map);
    }
    map.fitBounds(L.latLngBounds(points), { padding: [24, 24] });

    return () => {
      map.remove();
    };
  }, [requestSector, pickedKey, radiusKm]);

  return <div ref={el} className="map-real" role="img" aria-label={`Map of selected donors by sector around ${requestSector}`} />;
}
