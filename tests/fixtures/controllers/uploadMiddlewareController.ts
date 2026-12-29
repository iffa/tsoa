import { File, Middlewares, Post, Route, UploadedFile } from '@iffa/tsoa-runtime';
import type { RequestHandler } from 'express';

@Route('UploadMiddlewareTest')
export class UploadMiddlewareController {
  @Middlewares<RequestHandler>((_req, res) => void res.status(403).json('stopped'))
  @Post()
  public async upload(@UploadedFile() file: File): Promise<string> {
    return file.originalname;
  }
}
