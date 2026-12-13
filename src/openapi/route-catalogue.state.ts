/**
 * @fileoverview Whether `prepareBymaxRouteCatalogue` built a catalogue in this application. One
 * instance per container, read by the capability listing.
 * @layer Service
 */
import { Injectable } from '@nestjs/common'

/** The record of the preparation. */
@Injectable()
export class RouteCatalogueState {
  private prepared = false

  /** @param prepared - Whether a catalogue is held now. */
  record(prepared: boolean): void {
    this.prepared = prepared
  }

  /** @returns Whether a catalogue is held. */
  isPrepared(): boolean {
    return this.prepared
  }
}
