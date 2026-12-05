import mongoose from 'mongoose';
import { Product } from '../models/product.model.js';
import { ApiError } from '../utils/apiError.js';
import { ApiResponse } from '../utils/apiResponse.js';

// @desc    Get all products
// @route   GET /api/v1/products
// @access  Public
export const getProducts = async (req, res, next) => {
  try {
    const { category, brand, search } = req.query;
    let query = {};

    if (category && category !== 'all') {
      const catList = category.split(',').map((c) => c.trim()).filter(Boolean);
      if (catList.length === 1) {
        const escaped = catList[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const pattern = escaped.replace(/[- ]+/g, '[- ]?');
        query.category = new RegExp(`^${pattern}$`, 'i');
      } else if (catList.length > 1) {
        query.category = {
          $in: catList.map((c) => {
            const escaped = c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const pattern = escaped.replace(/[- ]+/g, '[- ]?');
            return new RegExp(`^${pattern}$`, 'i');
          })
        };
      }
    }

    if (brand && brand !== 'all') {
      const brandList = brand.split(',').map((b) => b.trim()).filter(Boolean);
      if (brandList.length === 1) {
        const escaped = brandList[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        query.brand = new RegExp(`^${escaped}$`, 'i');
      } else if (brandList.length > 1) {
        query.brand = {
          $in: brandList.map((b) => {
            const escaped = b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            return new RegExp(`^${escaped}$`, 'i');
          })
        };
      }
    }

    if (search) {
      const cleanSearch = search.trim();
      const escaped = cleanSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = escaped.replace(/\s+/g, '[- ]?');
      const searchRegex = new RegExp(pattern, 'i');
      query.$or = [
        { name: searchRegex },
        { description: searchRegex },
        { brand: searchRegex },
        { category: searchRegex }
      ];
    }

    const products = await Product.find(query).sort({ createdAt: -1 });
    return res.status(200).json(new ApiResponse(200, products, 'Products fetched successfully'));
  } catch (error) {
    next(error);
  }
};

// @desc    Get all unique categories and product counts
// @route   GET /api/v1/products/categories
// @access  Public
export const getCategories = async (req, res, next) => {
  try {
    const categories = await Product.distinct('category');
    const counts = await Product.aggregate([
      { $group: { _id: '$category', count: { $sum: 1 } } }
    ]);

    const countsMap = {};
    counts.forEach((item) => {
      if (item._id) countsMap[item._id] = item.count;
    });

    return res.status(200).json(
      new ApiResponse(200, { categories, counts: countsMap }, 'Categories fetched successfully')
    );
  } catch (error) {
    next(error);
  }
};

// @desc    Get single product by id
// @route   GET /api/v1/products/:id
// @access  Public
export const getProductById = async (req, res, next) => {
  try {
    const rawId = req.params.id;
    const isMongoId = mongoose.Types.ObjectId.isValid(rawId) && /^[0-9a-fA-F]{24}$/.test(String(rawId));
    let product;
    if (isMongoId) {
      product = await Product.findById(rawId);
    }
    if (!product) {
      product = await Product.findOne({ id: rawId });
    }
    if (!product) {
      return next(new ApiError(404, 'Product not found'));
    }
    return res.status(200).json(new ApiResponse(200, product, 'Product fetched successfully'));
  } catch (error) {
    next(error);
  }
};

// @desc    Create a new product (Admin)
// @route   POST /api/v1/products
// @access  Admin / Public for demo
export const createProduct = async (req, res, next) => {
  try {
    const {
      name,
      brand,
      category,
      description,
      image,
      price,
      mrp,
      isVeg,
      isBestseller,
      stockQuantity,
      variants
    } = req.body;

    if (!name || !brand || !category || !image || !price) {
      return next(new ApiError(400, 'Missing required product fields'));
    }

    const productId = req.body.id || `mb-prod-${Date.now()}`;
    const docPayload = {
      id: productId,
      name,
      brand,
      category,
      description: description || `${name} premium supplement by ${brand}`,
      image,
      price: Number(price),
      mrp: Number(mrp) || Number(price),
      isVeg: isVeg !== false,
      isBestseller: !!isBestseller,
      isActive: req.body.isActive !== false,
      stockQuantity: Number(stockQuantity) || 50,
      variants: variants && variants.length > 0 ? variants : [
        {
          weight: 'Standard',
          flavor: 'Regular',
          price: Number(price),
          mrp: Number(mrp) || Number(price),
          unitPrice: `₹${Math.round(price / 10)} / 100 g`
        }
      ]
    };

    // Upsert by custom id when provided so concurrent syncs never insert duplicate products
    const product = req.body.id
      ? await Product.findOneAndUpdate(
          { id: req.body.id },
          { $set: docPayload },
          { upsert: true, new: true, setDefaultsOnInsert: true }
        )
      : await Product.create(docPayload);

    return res.status(201).json(new ApiResponse(201, product, 'Product created successfully'));
  } catch (error) {
    next(error);
  }
};

// @desc    Update a product (Admin)
// @route   PUT /api/v1/products/:id
// @access  Admin
export const updateProduct = async (req, res, next) => {
  try {
    const rawId = req.params.id;
    const isMongoId = mongoose.Types.ObjectId.isValid(rawId) && /^[0-9a-fA-F]{24}$/.test(String(rawId));
    
    let product;
    if (isMongoId) {
      product = await Product.findByIdAndUpdate(rawId, req.body, {
        new: true,
        runValidators: true
      });
    } else {
      product = await Product.findOneAndUpdate({ id: rawId }, req.body, {
        new: true,
        runValidators: true
      });
    }

    if (!product) {
      return next(new ApiError(404, 'Product not found'));
    }

    return res.status(200).json(new ApiResponse(200, product, 'Product updated successfully'));
  } catch (error) {
    next(error);
  }
};

// @desc    Delete a product (Admin)
// @route   DELETE /api/v1/products/:id
// @access  Admin
export const deleteProduct = async (req, res, next) => {
  try {
    const rawId = req.params.id;
    const isMongoId = mongoose.Types.ObjectId.isValid(rawId) && /^[0-9a-fA-F]{24}$/.test(String(rawId));

    let product;
    if (isMongoId) {
      product = await Product.findByIdAndDelete(rawId);
    } else {
      product = await Product.findOneAndDelete({ id: rawId });
    }

    if (!product) {
      return next(new ApiError(404, 'Product not found'));
    }

    return res.status(200).json(new ApiResponse(200, null, 'Product deleted successfully'));
  } catch (error) {
    next(error);
  }
};

// @desc    Quick stock update (Admin)
// @route   PATCH /api/v1/products/:id/stock
// @access  Admin
export const updateStockQuantity = async (req, res, next) => {
  try {
    const { stockQuantity, delta } = req.body;
    let update;
    if (typeof delta === 'number') {
      update = { $inc: { stockQuantity: delta } };
    } else if (typeof stockQuantity === 'number') {
      update = { $set: { stockQuantity: Math.max(0, stockQuantity), inStock: stockQuantity > 0 } };
    } else {
      return next(new ApiError(400, 'Provide stockQuantity or delta'));
    }

    const rawId = req.params.id;
    const isMongoId = mongoose.Types.ObjectId.isValid(rawId) && /^[0-9a-fA-F]{24}$/.test(String(rawId));
    const product = isMongoId
      ? await Product.findByIdAndUpdate(rawId, update, { new: true })
      : await Product.findOneAndUpdate({ id: rawId }, update, { new: true });
    if (!product) return next(new ApiError(404, 'Product not found'));

    if (product.stockQuantity < 0) {
      product.stockQuantity = 0;
      product.inStock = false;
      await product.save();
    } else if (product.stockQuantity === 0 && product.inStock) {
      product.inStock = false;
      await product.save();
    } else if (product.stockQuantity > 0 && !product.inStock) {
      product.inStock = true;
      await product.save();
    }

    return res.status(200).json(new ApiResponse(200, { _id: product._id, stockQuantity: product.stockQuantity, inStock: product.inStock }, 'Stock updated'));
  } catch (error) {
    next(error);
  }
};

// @desc    Bulk product actions (mark OOS, discount %, delete, toggle active)
// @route   POST /api/v1/products/bulk-action
// @access  Admin
export const bulkProductAction = async (req, res, next) => {
  try {
    const { action, productIds, discountPercent, isActive } = req.body;
    if (!Array.isArray(productIds) || productIds.length === 0) {
      return next(new ApiError(400, 'Product IDs array required'));
    }

    const validMongoIds = productIds.filter((id) => mongoose.Types.ObjectId.isValid(id) && /^[0-9a-fA-F]{24}$/.test(String(id)));
    const idFilter = {
      $or: [
        ...(validMongoIds.length > 0 ? [{ _id: { $in: validMongoIds } }] : []),
        { id: { $in: productIds } }
      ]
    };

    if (action === 'delete') {
      await Product.deleteMany(idFilter);
      return res.status(200).json(new ApiResponse(200, null, `${productIds.length} products deleted successfully`));
    }

    if (action === 'mark_oos') {
      await Product.updateMany(idFilter, { $set: { stockQuantity: 0, inStock: false } });
      return res.status(200).json(new ApiResponse(200, null, `${productIds.length} products marked Out of Stock`));
    }

    if (action === 'toggle_active') {
      await Product.updateMany(idFilter, { $set: { isActive: !!isActive } });
      return res.status(200).json(new ApiResponse(200, null, `${productIds.length} products ${isActive ? 'activated' : 'hidden'}`));
    }

    if (action === 'apply_discount') {
      const pct = Math.min(90, Math.max(1, Number(discountPercent) || 10));
      const factor = (100 - pct) / 100;
      const prods = await Product.find(idFilter);
      for (const p of prods) {
        if (p.mrp) {
          p.price = Math.round(p.mrp * factor);
        } else if (p.price) {
          p.price = Math.round(p.price * factor);
        }
        if (p.variants && p.variants.length > 0) {
          p.variants.forEach((v) => {
            if (v.mrp) v.price = Math.round(v.mrp * factor);
            else if (v.price) v.price = Math.round(v.price * factor);
          });
        }
        await p.save();
      }
      return res.status(200).json(new ApiResponse(200, null, `${pct}% discount applied to ${prods.length} products`));
    }

    return next(new ApiError(400, 'Invalid bulk action provided'));
  } catch (error) {
    next(error);
  }
};
