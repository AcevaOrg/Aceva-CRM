import { CallHandler, ExecutionContext, HttpException, Injectable, NestInterceptor } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Observable } from 'rxjs';
import { IMPORT_MAX_BYTES } from './rules/sheet-import-rules';
import { uploadProblem } from './rules/sheet-import-file';

/**
 * The limits of the multipart reader on the import routes. One file in the field `file`, at most 2 MB (a byte more and the reader
 * stops: it never buffers a larger file), and the one text box `submit`: a handful of short fields, nothing else. The reader's own
 * checks run BEFORE the file is read by anything else, so a request that breaks them costs the server almost nothing.
 */
export const IMPORT_UPLOAD_LIMITS = {
  fileSize: IMPORT_MAX_BYTES,
  files: 1,
  fields: 4,
  fieldSize: 64,
  fieldNameSize: 40,
  parts: 6,
  headerPairs: 40,
} as const;

const FileReader = FileInterceptor('file', { limits: { ...IMPORT_UPLOAD_LIMITS } });

/**
 * Reads the upload of the import routes (`POST /sheet/import` and `POST /sheet/import/commit`) and turns every way it can break into the
 * house answer `{ statusCode, code, message }`: too big is 413 `file_too_large`; two files, a file in another field, too many parts,
 * a body cut short or not multipart at all are 400 (`bad_upload`; a missing file is the service's 400 `no_file`). Nothing the reader
 * says is sent back as it is (its text can carry the sender's own words), and nothing the sender does here can be a 500.
 *
 * Guards run before interceptors, so a person without the permissions is refused (404) before a byte of the body is read.
 */
@Injectable()
export class SheetImportUpload implements NestInterceptor {
  private readonly reader = new FileReader();

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    try {
      return await this.reader.intercept(context, next);
    } catch (error) {
      const status = error instanceof HttpException ? error.getStatus() : null;
      const message = error instanceof Error ? error.message : '';
      const problem = uploadProblem(status, message);
      const { status: statusCode, ...body } = problem;
      throw new HttpException({ statusCode, ...body }, statusCode);
    }
  }
}
