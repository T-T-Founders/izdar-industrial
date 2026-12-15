/** Next links replace the editor without firing beforeunload. Do not
 * intercept a new tab, download, in-page anchor or external navigation. */
export function replacesFile(
  event: Pick<MouseEvent, "defaultPrevented" | "button" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
  link: Pick<HTMLAnchorElement, "target" | "origin" | "pathname" | "search">,
  page: Pick<Location, "origin" | "pathname" | "search">
) {
  return !event.defaultPrevented && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
    (!link.target || link.target.toLowerCase() === "_self") && link.origin === page.origin &&
    (link.pathname !== page.pathname || link.search !== page.search);
}

export function protectCorrectionDraft(message: string) {
  const controller = new AbortController();
  const { signal } = controller;
  document.addEventListener("click", event => {
    const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>("a[href]:not([download])");
    if (link && replacesFile(event, link, location) && !window.confirm(message)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, { capture: true, signal });

  // A client-side Back/Forward traversal is not a link click. Use the
  // browser's cancellable event when available; never rewrite its history.
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  navigation?.addEventListener("navigate", event => {
    const { navigationType, destination } = event as Event & {
      navigationType?: string; destination?: { sameDocument: boolean };
    };
    if (event.cancelable && navigationType === "traverse" && destination?.sameDocument && !window.confirm(message)) {
      event.preventDefault();
    }
  }, { signal });
  window.addEventListener("beforeunload", event => {
    event.preventDefault();
    event.returnValue = true; // Older browsers show their own generic warning.
  }, { signal });
  return () => controller.abort();
}
