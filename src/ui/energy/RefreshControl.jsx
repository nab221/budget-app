import { format } from 'date-fns';

/** `Updated HH:mm ↻` in the Energy header — re-fetches everything (clears the session cache). */
export default function RefreshControl({ updatedAt, onRefresh }) {
  return (
    <span className="muted energy__updated">
      {updatedAt && `Updated ${format(updatedAt, 'HH:mm')}`}
      <button type="button" className="btn btn--sm" aria-label="Refresh" onClick={onRefresh}>
        ↻
      </button>
    </span>
  );
}
