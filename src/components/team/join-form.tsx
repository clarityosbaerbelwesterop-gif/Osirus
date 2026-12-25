import { Field } from "../ui/field";

/**
 * Type or paste an invitation. A plain form that opens /app/team with the
 * code: the page then shows what the invitation is about before anyone
 * joins.
 */
export function JoinForm() {
  return (
    <form className="stack" action="/app/team" method="get">
      <Field
        label="Einladungslink oder Code"
        hint="Beides bekommst du von der Person, die dein Team leitet oder verwaltet."
      >
        {(props) => (
          <input
            {...props}
            className="input"
            name="code"
            required
            minLength={16}
            maxLength={300}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
          />
        )}
      </Field>
      <div>
        <button type="submit" className="btn btn-secondary">
          Einladung ansehen
        </button>
      </div>
    </form>
  );
}
