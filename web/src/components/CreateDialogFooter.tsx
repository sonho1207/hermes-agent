import { Button } from "@nous-research/ui/ui/components/button";
import { Spinner } from "@nous-research/ui/ui/components/spinner";
import { useI18n } from "@/i18n";

interface CreateDialogFooterProps {
  canCreate: boolean;
  creating: boolean;
  onCancel: () => void;
  onCreate: () => void;
}

/** Cancel + Create row of a create dialog: Create waits for a valid draft and the request in flight. */
export function CreateDialogFooter({ canCreate, creating, onCancel, onCreate }: CreateDialogFooterProps) {
  const { t } = useI18n();
  return (
    <div className="os-footer flex justify-end gap-2">
      <Button type="button" size="sm" outlined onClick={onCancel} disabled={creating}>
        {t.common.cancel}
      </Button>
      <Button
        className="uppercase"
        size="sm"
        onClick={onCreate}
        disabled={creating || !canCreate}
        prefix={creating ? <Spinner /> : undefined}
      >
        {creating ? t.common.creating : t.common.create}
      </Button>
    </div>
  );
}
