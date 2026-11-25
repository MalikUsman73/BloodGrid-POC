import { useEffect, useState } from 'react';
import { useApp } from '../state/AppContext';
import { BLOOD_BANKS, banksNear, type BloodBank } from '../workflow';
import { Alert } from './kit';

/**
 * For a critical request: the registered blood banks nearest the hospital. BloodGrid does not reserve
 * blood or message them, so the seeker contacts a bank themselves while donors are being asked.
 * The list comes from the registry an administrator keeps; the built-in list stands in if it cannot be read.
 */
export function NearbyBanks({ sector }: { sector: string }) {
  const { repo } = useApp();
  const [registry, setRegistry] = useState<BloodBank[]>(BLOOD_BANKS);
  useEffect(() => {
    let live = true;
    repo.listBanks().then((b) => { if (live && b.length > 0) setRegistry(b); }).catch(() => undefined);
    return () => { live = false; };
  }, [repo]);
  const banks = banksNear(sector, 4, registry);
  return (
    <Alert tone="warn" title="Critical: you can also contact a blood bank directly">
      <p style={{ margin: '0 0 6px' }}>These registered banks are closest to the hospital. BloodGrid keeps asking donors in the meantime.</p>
      <ul className="plain-list">
        {banks.map(({ bank, distanceKm }) => (
          <li key={bank.id}>
            <span>{bank.name}<span className="hint" style={{ display: 'block' }}>{bank.kind} · {bank.sector}</span></span>
            <span className="num nowrap">{distanceKm.toFixed(1)} km</span>
          </li>
        ))}
      </ul>
    </Alert>
  );
}
