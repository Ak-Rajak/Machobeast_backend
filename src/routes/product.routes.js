import express from 'express';
import {
  getProducts,
  getProductById,
  getCategories,
  createProduct,
  updateProduct,
  deleteProduct,
  updateStockQuantity,
  bulkProductAction
} from '../controllers/product.controller.js';
import { protect, admin } from '../middlewares/auth.middleware.js';

const router = express.Router();

// Public routes
router.get('/categories', getCategories);
router.get('/', getProducts);
router.get('/:id', getProductById);

// Admin-only routes
router.post('/bulk-action', protect, admin, bulkProductAction);
router.post('/', protect, admin, createProduct);
router.put('/:id', protect, admin, updateProduct);
router.patch('/:id/stock', protect, admin, updateStockQuantity);
router.delete('/:id', protect, admin, deleteProduct);

export default router;
