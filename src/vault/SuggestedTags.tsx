import { pendingTags, type SuggestionItem } from "../../shared/tagSuggestions";
import "./suggested-tags.css";

/** Vault and Inbox: a suggested hashtag opens its hashtag page, where it can be confirmed. */
export function SuggestedTags({ item, onOpen }: { item: SuggestionItem; onOpen: (tag: string) => void }) {
  const suggestions = pendingTags(item);
  if (!suggestions.length) return null;
  return (
    <div className="hs-tags hs-vault-tags" data-testid="vault-suggestions">
      {suggestions.map(({ tag }) => (
        <button type="button" key={tag} className="hs-suggested" data-testid="suggested-tag" aria-label={"Suggested hashtag #" + tag}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => { event.stopPropagation(); onOpen(tag); }}>#{tag}</button>
      ))}
    </div>
  );
}

/** The italic hashtag opens its page, just like any other hashtag. Confirmation is done with the link button. */
export function SuggestionLink({ tag, onOpen }: { tag: string; onOpen: (tag: string) => void }) {
  return (
    <button type="button" className="hs-suggested" data-testid="suggested-tag" aria-label={"Open suggested hashtag #" + tag}
      onClick={(event) => { event.stopPropagation(); onOpen(tag); }}>#{tag}</button>
  );
}
