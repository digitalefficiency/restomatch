'use client';

/**
 * Enter in a field presses the form's FIRST submit button in page order, also one that stands outside the form and
 * joins it through `form` (HTML, "implicit submission"). Where an OutsideSubmitButton stands before the form, this
 * goes before it. It is for Enter alone: nothing to see, no stop for Tab, nothing for a screen reader. It presses the
 * form's own button, so that one shows its spinner and a second Enter is not a second attempt; before the page's
 * script has loaded it submits the form itself, to the same action.
 */
export function EnterSubmit({ form }: { form: string }) {
  return (
    <button
      type="submit"
      form={form}
      tabIndex={-1}
      aria-hidden="true"
      className="sr-only"
      onClick={(e) => {
        const own = e.currentTarget.form?.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (!own) return;
        e.preventDefault();
        own.click();
      }}
    />
  );
}
