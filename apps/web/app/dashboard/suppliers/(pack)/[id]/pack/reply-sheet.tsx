'use client';

import { useState } from 'react';
import { Copy, Mail, MessageCircle } from 'lucide-react';
import { Button, Field, LinkButton, Sheet, Textarea, useToast } from '@/lib/components';
import { useT } from '@/lib/i18n/client';
import { supplierPack } from '@/lib/i18n/messages/supplierPack';
import { withText } from './model';

export interface Draft {
  text: string;
  waHref: string | null;
  mailtoHref: string | null;
}

/** The draft of a reply: to change, to copy, or to open in the owner's own mail or WhatsApp. Nothing is sent from here. */
export function ReplySheet({ draft, onClose }: { draft: Draft; onClose: () => void }) {
  const t = useT(supplierPack);
  const toast = useToast();
  const [text, setText] = useState(draft.text);
  return (
    <Sheet open onClose={onClose} title={t('reply.title')} detent="auto">
      <div className="space-y-3 pb-2">
        <Field label={t('reply.text')} htmlFor="reply-text">
          <Textarea id="reply-text" rows={6} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            icon={<Copy className="h-4 w-4" aria-hidden="true" />}
            onClick={() =>
              void navigator.clipboard.writeText(text).then(
                () => toast.success(t('reply.copied')),
                () => toast.error(t('reply.copyFailed')),
              )
            }
          >
            {t('reply.copy')}
          </Button>
          {draft.mailtoHref ? (
            <LinkButton hard variant="secondary" href={withText(draft.mailtoHref, text)} icon={<Mail className="h-4 w-4" aria-hidden="true" />}>
              {t('reply.mail')}
            </LinkButton>
          ) : null}
          {draft.waHref ? (
            <LinkButton hard variant="secondary" href={withText(draft.waHref, text)} target="_blank" rel="noopener noreferrer" icon={<MessageCircle className="h-4 w-4" aria-hidden="true" />}>
              {t('reply.whatsapp')}
            </LinkButton>
          ) : null}
        </div>
        {!draft.mailtoHref && !draft.waHref ? <p className="text-sub text-fg-secondary">{t('reply.noContact')}</p> : null}
      </div>
    </Sheet>
  );
}
