import React, { useId, useState } from 'react';
import { LocateFixed, MapPin } from 'lucide-react';
import { getCurrentPosition } from '../utils/location';

const LocationRestriction = ({ value, onChange, disabled = false, onBusyChange }) => {
  const id = useId();
  const [locating, setLocating] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const change = (field, fieldValue) => onChange({ ...value, [field]: fieldValue });

  const useMyLocation = async () => {
    setLocating(true);
    onBusyChange?.(true);
    setMessage('');
    setError('');
    try {
      const { coords } = await getCurrentPosition();
      onChange({
        ...value,
        latitude: coords.latitude.toFixed(7),
        longitude: coords.longitude.toFixed(7),
      });
      setMessage(
        `Classroom point set (±${Math.ceil(coords.accuracy)} m device accuracy). Verify coordinates before saving.`
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setLocating(false);
      onBusyChange?.(false);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-slate-50/80 p-4 sm:p-5 space-y-3.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <span className="w-7 h-7 rounded-lg bg-indigo-100 text-indigo-600 flex items-center justify-center">
            <MapPin className="w-4 h-4" />
          </span>
          <span>Classroom GPS Verification</span>
        </h3>
        {value.requiresLocation && (
          <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-100 text-indigo-800">
            {value.radiusMeters || 100} m radius
          </span>
        )}
      </div>

      <label className="flex items-start gap-2.5 text-sm font-semibold text-slate-700 cursor-pointer">
        <input
          type="checkbox"
          checked={value.requiresLocation}
          disabled={disabled || locating}
          onChange={(event) => change('requiresLocation', event.target.checked)}
          className="mt-1 rounded text-indigo-600 focus:ring-indigo-600"
        />
        <span>Require students to be physically near the classroom</span>
      </label>

      {value.requiresLocation ? (
        <div className="space-y-3 pt-1">
          <p className="text-xs text-slate-600 leading-relaxed">
            Set the classroom coordinates and allowed distance. Students must grant precise location access when confirming check-in.
          </p>
          <button
            type="button"
            disabled={disabled || locating}
            onClick={useMyLocation}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-sm transition disabled:opacity-50"
          >
            <LocateFixed className="w-4 h-4 text-indigo-600" />
            {locating ? 'Detecting classroom GPS…' : 'Use My Current Location'}
          </button>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor={`${id}-latitude`} className="block text-xs font-semibold text-slate-600 mb-1">
                Classroom latitude
              </label>
              <input
                id={`${id}-latitude`}
                type="number"
                step="any"
                min="-90"
                max="90"
                required
                value={value.latitude}
                disabled={disabled || locating}
                onChange={(event) => change('latitude', event.target.value)}
                placeholder="e.g., 11.5564"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-600 outline-none"
              />
            </div>
            <div>
              <label htmlFor={`${id}-longitude`} className="block text-xs font-semibold text-slate-600 mb-1">
                Classroom longitude
              </label>
              <input
                id={`${id}-longitude`}
                type="number"
                step="any"
                min="-180"
                max="180"
                required
                value={value.longitude}
                disabled={disabled || locating}
                onChange={(event) => change('longitude', event.target.value)}
                placeholder="e.g., 104.9282"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-600 outline-none"
              />
            </div>
          </div>
          <div>
            <label htmlFor={`${id}-radius`} className="block text-xs font-semibold text-slate-600 mb-1">
              Allowed distance (meters)
            </label>
            <input
              id={`${id}-radius`}
              type="number"
              min="10"
              max="5000"
              step="1"
              required
              disabled={disabled || locating}
              value={value.radiusMeters}
              onChange={(event) => change('radiusMeters', event.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-600 outline-none"
            />
          </div>
          <p className="text-xs text-slate-500">
            100 m is recommended (range 10–5,000 m). Works over HTTPS or localhost.
          </p>
          {message && (
            <p role="status" className="text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl p-2.5">
              {message}
            </p>
          )}
          {error && (
            <p role="alert" className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-2.5">
              {error} You can also enter the classroom coordinates manually.
            </p>
          )}
        </div>
      ) : (
        <p className="text-xs text-slate-500">GPS location is not required for this session.</p>
      )}
    </section>
  );
};

export default LocationRestriction;
