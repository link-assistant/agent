import { EOL } from 'os';
import { encodeLine } from 'lino-objects-codec';

let linoOutput = false;

export function setLinoOutput(enabled: boolean) {
  linoOutput = enabled;
}

/**
 * Encode one complete CLI record, including its line ending. Use the JSON
 * representation so optional fields, safe log values and errors match JSON
 * consumers' view of the same event. File logs keep their original format.
 */
export function formatEventLine(json: string, lino = linoOutput): string {
  return lino ? encodeLine({ obj: JSON.parse(json) }) + EOL : json;
}
