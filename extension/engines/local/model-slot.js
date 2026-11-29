/*
 * DomTrans — on-device mode: ModelSlot, one on-device model (a Translator for
 * one language pair, or the LanguageDetector) and the steps to get it ready.
 *
 *   idle ─► checking ─► creating ─► ready
 *                │          │
 *                │          └─► failed (download or creation failed)
 *                ├─► unsupported (this device / pair can't do it)
 *                └─► needs-gesture ─► creating …
 *
 * Chrome lets a site create a model whose availability is "downloadable" or
 * "downloading" (and every model counts as downloadable on a site until that
 * site has created it once) only right after the user clicked or typed on the
 * page. Such slots wait in `needs-gesture` until start() is called from a
 * user gesture.
 */
(() => {
  'use strict';

  const NS = globalThis.DomTrans;
  NS.local ??= {};
  if (NS.local.ModelSlot) return;

  class ModelSlot {
    /** @type {'idle'|'checking'|'needs-gesture'|'creating'|'ready'|'unsupported'|'failed'} */
    state = 'idle';
    /** The model, once ready. */
    instance = null;
    /** Download progress from 0 to 1 while creating; null when unknown. */
    progress = null;
    /** When the slot failed (ms since epoch). */
    failedAt = 0;

    #api;
    #options;
    #onChange;
    #preparing = null;
    #disposed = false;

    /**
     * @param {{ availability(options: object): Promise<string>, create(options: object): Promise<any> }} api
     *   Translator or LanguageDetector.
     * @param {object} options  Passed to availability() and create().
     * @param {(slot: ModelSlot) => void} onChange  Called on every state or progress change.
     */
    constructor(api, options, onChange) {
      this.#api = api;
      this.#options = options;
      this.#onChange = onChange;
    }

    /**
     * Checks availability once, then creates the model straight away when
     * allowed; otherwise leaves the slot in needs-gesture or unsupported.
     * Resolves once a model that is already on the device is ready; a model
     * that must be downloaded first is left creating, so callers don't wait
     * for the download. Concurrent calls share the same work.
     *
     * @param {() => boolean} hasUserActivation
     */
    prepare(hasUserActivation) {
      return (this.#preparing ??= this.#prepare(hasUserActivation));
    }

    async #prepare(hasUserActivation) {
      this.#setState('checking');
      let availability;
      try {
        availability = await this.#api.availability(this.#options);
      } catch {
        availability = 'unavailable'; // e.g. blocked by Permissions Policy in a cross-origin frame
      }
      if (this.#disposed) return;
      if (availability === 'unavailable') this.#setState('unsupported');
      else if (availability === 'available') await this.start();
      else if (hasUserActivation()) this.start();
      else this.#setState('needs-gesture');
    }

    /**
     * Creates the model. When the slot is in needs-gesture, call this
     * synchronously from a user gesture (click, key press).
     *
     * @returns {Promise<void>} settles (never rejects) when creation succeeded or failed
     */
    start() {
      if (this.#disposed || (this.state !== 'checking' && this.state !== 'needs-gesture')) return Promise.resolve();
      this.#setState('creating');

      let creating;
      try {
        creating = this.#api.create({
          ...this.#options,
          monitor: (m) =>
            m.addEventListener('downloadprogress', (e) => {
              this.progress = e.loaded;
              this.#onChange(this);
            }),
        });
      } catch (err) {
        creating = Promise.reject(err);
      }

      return Promise.resolve(creating).then(
        (instance) => {
          if (this.#disposed) {
            instance?.destroy?.();
            return;
          }
          this.instance = instance;
          this.progress = null;
          this.#setState('ready');
        },
        (err) => {
          if (this.#disposed) return;
          this.progress = null;
          if (err && err.name === 'NotAllowedError') {
            this.#setState('needs-gesture'); // the gesture had expired; wait for the next one
          } else {
            this.failedAt = Date.now();
            this.#setState('failed');
          }
        }
      );
    }

    dispose() {
      this.#disposed = true;
      try {
        this.instance?.destroy?.();
      } catch {
        // Already destroyed.
      }
      this.instance = null;
    }

    #setState(state) {
      this.state = state;
      this.#onChange(this);
    }
  }

  NS.local.ModelSlot = ModelSlot;
})();
