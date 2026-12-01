/** Set by the map view so the confirm popup and the right panel can reach the tool controller. `escape` is the Escape key: it drops the gesture, or leaves the tool when there is none. */
export const toolActions: { confirm(): void; cancel(): void; escape(): void } = {
  confirm: () => undefined,
  cancel: () => undefined,
  escape: () => undefined,
};
