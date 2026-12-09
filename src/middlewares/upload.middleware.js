const multer = require('multer');
const AppError = require('../utils/app-error');

const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  if (!file || !file.mimetype || !file.mimetype.startsWith('image/')) {
    return cb(new AppError('Only image files are allowed', 400), false);
  }

  cb(null, true);
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 5 * 1024 * 1024,
  },
});

const harvestImages = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 + 1, files: 5, fields: 5, fieldSize: 8192 },
}).array('images', 5);

module.exports = upload;
module.exports.harvestImages = (req, res, next) => {
  if (!req.is('multipart/form-data')) {
    return next(new AppError('Use multipart/form-data to upload harvest images', 415));
  }
  return harvestImages(req, res, (error) => {
    // Busboy emits plain errors for incomplete or malformed multipart bodies.
    if (error && !(error instanceof multer.MulterError)) {
      return next(new AppError('Invalid multipart form data', 400));
    }
    return next(error);
  });
};
