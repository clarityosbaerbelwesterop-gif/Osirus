/** A channel on its way: the list beside it is there already. */
export default function Loading() {
  return (
    <div className="channel">
      <section className="channel-room">
        <div className="channel-head" />
        <p className="sr-only" role="status">
          Der Kanal wird geladen …
        </p>
        <div className="channel-skeleton" aria-hidden="true">
          {[1, 2, 3, 4].map((row) => (
            <div key={row}>
              <span className="skeleton" />
              <span className="skeleton" />
              <span className="skeleton" />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
