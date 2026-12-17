import { BadRequestException, Logger, ServiceUnavailableException } from '@nestjs/common';
import { Attachment, detectAttachment, SCANNED_MIMES } from './file-type';
import { MalwareScanner } from './malware-scanner';

const logger = new Logger('AttachmentUpload');

/**
 * For an attachment outside the chat (a task, a finance record, a personal file): what it is, refused when it is not one of the
 * `allowed` kinds. ZIP and Excel files are checked for viruses BEFORE anything is written, and refused while the checker is
 * down. (The chat has its own way: it keeps such a file, unopenable, until it can be checked.)
 */
export async function acceptAttachment(
  buffer: Buffer,
  originalName: string,
  options: { allowed: ReadonlySet<string>; notAllowed: string; scanner: MalwareScanner },
): Promise<Attachment> {
  const found = detectAttachment(buffer, originalName);
  const refuse = (code: string, message: string) => new BadRequestException({ statusCode: 400, code, message });
  if (found && 'refused' in found) throw refuse(found.refused, found.message);
  if (!found || !options.allowed.has(found.mime)) throw refuse('file_type_not_allowed', options.notAllowed);
  if (!SCANNED_MIMES.has(found.mime)) return found;
  const result = await options.scanner.scan(buffer);
  if (result.verdict === 'infected') {
    logger.warn(`an upload was refused: malware found (${result.signature})`);
    throw refuse('file_infected', 'This file was blocked: the virus check found malware in it.');
  }
  if (result.verdict === 'unavailable') {
    logger.warn(`an upload was refused: the malware scanner is unavailable (${result.reason})`);
    throw new ServiceUnavailableException({ statusCode: 503, code: 'scan_unavailable', message: 'The virus check is not available right now, so ZIP and Excel files cannot be added here. Please try again in a few minutes.' });
  }
  return found;
}
