// Compiled by typecheck:tests; never executed or emitted into production.
import { CreateMultipartUploadCommand, ListPartsCommand, type S3Client } from '@aws-sdk/client-s3';

export async function verifySdkOutputInference(client: S3Client): Promise<void> {
  const created = await client.send(new CreateMultipartUploadCommand({ Bucket: 'bucket', Key: 'key' }));
  const uploadId: string | undefined = created.UploadId;
  void uploadId;
  // @ts-expect-error CreateMultipartUpload output does not contain a part listing.
  void created.Parts;
  const listed = await client.send(new ListPartsCommand({ Bucket: 'bucket', Key: 'key', UploadId: 'id' }));
  // @ts-expect-error A ListParts output cannot masquerade as a create response.
  const wrong: typeof created = { ...listed, UploadId: 123 };
  void wrong;
}
