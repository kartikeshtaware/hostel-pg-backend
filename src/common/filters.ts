import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';

/** Consistent error envelope: { error: { code, message, details? } } */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private log = new Logger('Exceptions');
  catch(ex: any, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    const req = host.switchToHttp().getRequest();
    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let message = 'Something went wrong. Please try again.';
    let details: any;
    if (ex instanceof HttpException) {
      status = ex.getStatus();
      const r: any = ex.getResponse();
      if (typeof r === 'string') message = r;
      else {
        code = r.code || (status === 400 ? 'VALIDATION_ERROR' : status === 401 ? 'UNAUTHORIZED' : status === 403 ? 'FORBIDDEN' : status === 404 ? 'NOT_FOUND' : status === 409 ? 'CONFLICT' : status === 429 ? 'RATE_LIMITED' : code);
        if (status === 429) message = 'Too many attempts. Please wait a minute and try again.';
        message = Array.isArray(r.message) ? 'Please check the highlighted fields.' : r.message || message;
        if (Array.isArray(r.message)) details = r.message;
        if (r.details) details = r.details;
      }
    } else if (ex?.name === 'ThrottlerException' || ex?.status === 429) {
      status = 429; code = 'RATE_LIMITED'; message = 'Too many attempts. Please wait a minute and try again.';
    } else if (ex?.code === '23P01') { // exclusion violation
      status = 409; code = 'BED_OVERLAP'; message = 'That bed is already taken for the selected dates.';
    } else if (ex?.code === '23505') { // unique violation
      status = 409; code = 'DUPLICATE'; message = 'A record with the same details already exists.';
    } else if (ex?.code === '22P02') { status = 400; code = 'INVALID_ID'; message = 'Invalid identifier.'; }
    else this.log.error(`${req.method} ${req.url} -> ${ex?.stack || ex}`);
    res.status(status).json({ error: { code, message, details } });
  }
}
