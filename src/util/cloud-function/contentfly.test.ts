import { CloudFunctions } from './cloud-functions';
import { Contentfly } from './contentfly';

jest.mock('./cloud-functions');

describe('Contentfly', () => {
  let serveMock: jest.Mock;

  beforeEach(() => {
    serveMock = jest.fn();
    (CloudFunctions as jest.Mock).mockImplementation(() => ({
      serve: serveMock,
    }));
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  it('should serve the cloud functions of the source directory on the given port and host', async () => {
    const contentfly = new Contentfly('/path/to/source');

    await contentfly.serveCloudFunctions(4000, '0.0.0.0');

    expect(CloudFunctions).toHaveBeenCalledWith('/path/to/source');
    expect(serveMock).toHaveBeenCalledWith(4000, '0.0.0.0');
  });

  it('should leave the host to the lower layer when none is given', async () => {
    const contentfly = new Contentfly('/path/to/source');

    await contentfly.serveCloudFunctions(4000);

    expect(CloudFunctions).toHaveBeenCalledWith('/path/to/source');
    expect(serveMock).toHaveBeenCalledWith(4000, undefined);
  });
});
